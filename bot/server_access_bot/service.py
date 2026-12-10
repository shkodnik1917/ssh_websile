import re
import threading
import time
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date, datetime
from typing import Protocol
from zoneinfo import ZoneInfo

from .domain import Application, Profile, ProvisionedAccess
from .provisioning import (
    CLUSTER_ACCOUNT_ABSENT,
    CLUSTER_ACCOUNT_FORBIDDEN,
    CLUSTER_HOST,
    VV_H200_CONNECTION,
    VV_H200_GROUP_URL,
    ProvisioningError,
)
from .ssh_keys import MAX_KEYS_PER_USER, SshPublicKey, parse_public_key
from .storage import Storage


class Provisioner(Protocol):
    def username_available(self, host: str, username: str) -> bool: ...

    def provision(
        self,
        host: str,
        username: str,
        *,
        full_name: str | None = None,
        owner_id: int | None = None,
        public_keys: Sequence[str] = (),
    ) -> ProvisionedAccess: ...

    def acknowledge(self, host: str, username: str, *, owner_id: int) -> None: ...

    def cluster_account_state(self, username: str) -> str: ...

    def install_keys(
        self, host: str, username: str, public_keys: Sequence[str]
    ) -> None: ...

    def reset_ipavlov_password(self, username: str) -> str: ...


class ValidationError(ValueError):
    pass


# Where an uploaded key stands with respect to the cluster.
KEYS_INSTALLED = "installed"
KEYS_WAIT_FOR_ACCESS = "wait_for_access"
KEYS_INSTALL_FAILED = "install_failed"
CLUSTER_NICK_FORBIDDEN_TEXT = (
    "Этот ник на кластере занят служебной или администраторской учёткой, бот "
    "с такими не работает. Обратитесь к администратору кластера."
)
CLUSTER_NICK_TAKEN_TEXT = (
    "Этот ник уже занят на кластере. Укажите свободный ник или попросите "
    "администратора подтвердить, что существующая учётка ваша."
)


@dataclass(frozen=True)
class SshKeyResult:
    key: SshPublicKey
    is_new: bool
    state: str


USERNAME_RE = re.compile(r"^[a-z_][a-z0-9_-]{0,31}$")
ALIBABA_USERNAME_RE = re.compile(r"^[a-z][a-z0-9_-]{1,30}$")
IPAVLOV_USERNAME_RE = re.compile(r"^[a-z][a-z0-9_-]{1,31}$")
ALLOWED_HOSTS = frozenset(
    {
        "shkodnik_opt",
        "brain_lab",
        "vv_h200",
        "2_a100_brain",
        "mlsub",
        "alibaba_ascend",
        "ipavlov",
        CLUSTER_HOST,
    }
)
MOSCOW_TIME = ZoneInfo("Europe/Moscow")


def _human_name(value: str) -> bool:
    words = value.split()
    return len(words) >= 2 and all(word.replace("-", "").isalpha() for word in words)


def _access_term_ok(value: str) -> bool:
    if value == "бессрочно":
        return True
    try:
        return date.fromisoformat(value) >= datetime.now(MOSCOW_TIME).date()
    except ValueError:
        return False


def validate_profile(profile: Profile) -> None:
    if not _human_name(profile.full_name):
        raise ValidationError("Укажите имя и фамилию.")


def validate(application: Application) -> None:
    validate_profile(
        Profile(
            telegram_user_id=application.telegram_user_id,
            telegram_username=application.telegram_username,
            full_name=application.full_name,
            recommender=application.recommender,
        )
    )
    if not USERNAME_RE.fullmatch(application.server_username):
        raise ValidationError(
            "Некорректный серверный ник: нужны строчные латинские буквы, "
            "цифры, _ или -, максимум 32 символа."
        )
    if not _access_term_ok(application.access_term.strip()):
        raise ValidationError(
            "Укажите корректный срок доступа: сегодняшнюю или будущую дату либо «бессрочно»."
        )
    if not application.servers:
        raise ValidationError("Выберите хотя бы один сервер.")
    unknown = set(application.servers) - ALLOWED_HOSTS
    if unknown:
        raise ValidationError(f"Неизвестный сервер: {', '.join(sorted(unknown))}.")


class AccessService:
    def __init__(
        self,
        storage: Storage,
        provisioner: Provisioner,
        *,
        ascend_group_url: str = "",
    ) -> None:
        self.storage = storage
        self.provisioner = provisioner
        self.ascend_group_url = ascend_group_url
        self._submit_lock = threading.Lock()

    def validate_cluster_username(self, username: str) -> None:
        state = self.provisioner.cluster_account_state(username)
        if state == CLUSTER_ACCOUNT_FORBIDDEN:
            raise ValidationError(CLUSTER_NICK_FORBIDDEN_TEXT)
        if state != CLUSTER_ACCOUNT_ABSENT:
            raise ValidationError(CLUSTER_NICK_TAKEN_TEXT)

    def submit(self, application: Application) -> list[ProvisionedAccess]:
        with self._submit_lock:
            return self._submit_locked(application)

    def grant_external_access(self, application: Application) -> ProvisionedAccess:
        with self._submit_lock:
            if application.servers != ("alibaba_ascend",):
                raise ValidationError("Ручная выдача доступна только для Alibaba.")
            if self.storage.has_access(
                application.telegram_user_id, "alibaba_ascend"
            ):
                existing = next(
                    access
                    for access in self.storage.credentials_for(
                        application.telegram_user_id
                    )
                    if access.host == "alibaba_ascend"
                )
                if existing.username != application.server_username:
                    raise ValidationError(
                        "Alibaba уже связана с другим серверным ником."
                    )
                self._acknowledge_provisioning(
                    application.telegram_user_id, existing
                )
                return existing
            self.validate_request(application)
            if not self.ascend_group_url:
                raise RuntimeError("ASCEND_GROUP_URL is not configured")
            if not self.provisioner.username_available(
                "alibaba_ascend", application.server_username
            ):
                raise ValidationError(
                    "Этот серверный ник уже занят на Alibaba. Выберите другой ник."
                )
            provisioned = self.provisioner.provision(
                "alibaba_ascend",
                application.server_username,
                full_name=application.full_name,
                owner_id=application.telegram_user_id,
            )
            access = ProvisionedAccess(
                host=provisioned.host,
                username=provisioned.username,
                password=provisioned.password,
                connection=provisioned.connection,
                group_url=self.ascend_group_url,
                created=provisioned.created,
            )
            self.storage.save_application(application)
            self.storage.save_access(application.telegram_user_id, access)
            self._acknowledge_provisioning(application.telegram_user_id, access)
            self.storage.record_event(
                application.telegram_user_id,
                "account_created" if access.created else "account_exists",
                "alibaba_ascend",
            )
            return access

    def _acknowledge_provisioning(
        self, telegram_user_id: int, access: ProvisionedAccess
    ) -> None:
        try:
            self.provisioner.acknowledge(
                access.host, access.username, owner_id=telegram_user_id
            )
        except Exception as error:
            self.storage.record_event(
                telegram_user_id,
                "credential_recovery_cleanup_failed",
                access.host,
                type(error).__name__,
            )

    def validate_request(self, application: Application) -> None:
        validate(application)
        current_username = self.storage.server_username_for(
            application.telegram_user_id
        )
        if (
            current_username is not None
            and current_username != application.server_username
        ):
            raise ValidationError(
                f"Ваш серверный ник уже зафиксирован: {current_username}. "
                "Для его смены обратитесь к администратору."
            )
        if "mlsub" in application.servers and len(application.servers) != 1:
            raise ValidationError(
                "mlsub оформляется отдельной заявкой. Уберите остальные "
                "серверы и отправьте заявку только на mlsub."
            )
        if (
            "alibaba_ascend" in application.servers
            and not ALIBABA_USERNAME_RE.fullmatch(application.server_username)
        ):
            raise ValidationError(
                "Для Alibaba серверный ник должен содержать от 2 до 31 символа "
                "и начинаться со строчной латинской буквы."
            )
        if (
            "ipavlov" in application.servers
            and not IPAVLOV_USERNAME_RE.fullmatch(application.server_username)
        ):
            raise ValidationError(
                "Для ipavlov серверный ник должен содержать от 2 до 32 символов "
                "и начинаться со строчной латинской буквы."
            )
        if (
            "alibaba_ascend" in application.servers
            and len(application.full_name) > 64
        ):
            raise ValidationError(
                "Для Alibaba имя и фамилия должны занимать не больше 64 символов."
            )
        if "alibaba_ascend" in application.servers and (
            self.storage.has_access(application.telegram_user_id, "alibaba_ascend")
            or self.storage.has_registered_service(
                application.telegram_user_id, "alibaba_ascend"
            )
        ):
            raise ValidationError("Доступ к Alibaba уже отмечен как выданный.")
        if (
            "mlsub" in application.servers
            and not self.storage.has_access(application.telegram_user_id, "brain_lab")
            and not self.storage.has_registered_service(
                application.telegram_user_id, "brain_lab"
            )
        ):
            raise ValidationError(
                "Сначала подайте заявку на Новый сервер (BrainLab) и дождитесь "
                "её одобрения. После выдачи доступа вернитесь к заявке на mlsub."
            )

    def _submit_locked(self, application: Application) -> list[ProvisionedAccess]:
        self.validate_request(application)
        if "alibaba_ascend" in application.servers:
            raise ValidationError(
                "Доступ к Alibaba подтверждается администратором вручную."
            )
        # ipavlov first: it creates the FreeIPA account that vv_h200 also uses.
        requested_hosts = sorted(
            application.servers, key=lambda host: host != "ipavlov"
        )
        missing_hosts = [
            host
            for host in requested_hosts
            if not self.storage.has_access(application.telegram_user_id, host)
            and not self.storage.has_registered_service(
                application.telegram_user_id, host
            )
        ]
        username = application.server_username
        # Every server request is approved by a person first, so an account that
        # already sits in the FreeIPA brainlab pool is the applicant's, not a
        # collision: ipavlov reissues its password, and on vv_h200 it is the
        # very same account. The nick check stays for local-account hosts.
        vv_via_freeipa = False
        if "vv_h200" in missing_hosts:
            if self.storage.has_access(
                application.telegram_user_id, "ipavlov"
            ) or not self.provisioner.username_available("ipavlov", username):
                vv_via_freeipa = True
            elif "ipavlov" in application.servers:
                # The ipavlov step creates the account, unless someone else's
                # local VV account already holds the nick.
                vv_via_freeipa = self.provisioner.username_available(
                    "vv_h200", username
                )
        if CLUSTER_HOST in missing_hosts:
            self.validate_cluster_username(username)
        unavailable = [
            host
            for host in missing_hosts
            if host not in ("ipavlov", CLUSTER_HOST)
            and not (host == "vv_h200" and vv_via_freeipa)
            and not self.provisioner.username_available(host, username)
        ]
        if unavailable:
            raise ValidationError(
                "Этот серверный ник уже занят на: "
                + ", ".join(unavailable)
                + ". Выберите другой ник."
            )
        self.storage.save_application(application)
        result = []
        for host in missing_hosts:
            if host == "vv_h200" and vv_via_freeipa:
                # No local useradd: it races the LDAP sync and would shadow the
                # FreeIPA user. The password is the ipavlov one.
                access = ProvisionedAccess(
                    host="vv_h200",
                    username=username,
                    password=None,
                    connection=VV_H200_CONNECTION.format(user=username),
                    group_url=VV_H200_GROUP_URL,
                    created=False,
                )
            elif host == CLUSTER_HOST:
                # Login is by key only: every key the user has uploaded so far
                # goes in with the account. Keys uploaded later follow through
                # sync_ssh_keys.
                keys = self.storage.ssh_keys_for(application.telegram_user_id)
                access = self.provisioner.provision(
                    host,
                    username,
                    public_keys=[key.public_key for key in keys],
                )
            else:
                # full_name/owner_id are only consumed by hosts that create a
                # named account (ipavlov FreeIPA); the others ignore them.
                access = self.provisioner.provision(
                    host,
                    username,
                    full_name=application.full_name,
                    owner_id=application.telegram_user_id,
                )
            self.storage.save_access(application.telegram_user_id, access)
            if host == CLUSTER_HOST:
                self.storage.mark_ssh_keys_installed(
                    application.telegram_user_id,
                    [key.fingerprint for key in keys],
                    now=int(time.time()),
                )
            self.storage.record_event(
                application.telegram_user_id,
                "account_created" if access.created else "account_exists",
                host,
            )
            result.append(access)
        return result

    def credentials_for(self, telegram_user_id: int) -> list[ProvisionedAccess]:
        return self.storage.credentials_for(telegram_user_id)

    def add_ssh_key(self, telegram_user_id: int, text: str) -> SshKeyResult:
        """Store an uploaded public key and install it where access exists.

        Raises SshKeyError for text that is not a usable public key and
        ValidationError when the user already holds the maximum number of keys.
        """
        key = parse_public_key(text)
        stored = self.storage.ssh_keys_for(telegram_user_id)
        if (
            key.fingerprint not in {item.fingerprint for item in stored}
            and len(stored) >= MAX_KEYS_PER_USER
        ):
            raise ValidationError(
                f"Уже загружено {MAX_KEYS_PER_USER} ключей, это максимум. "
                "Чтобы убрать лишний, обратитесь к администратору."
            )
        is_new = self.storage.add_ssh_key(
            telegram_user_id,
            fingerprint=key.fingerprint,
            key_type=key.key_type,
            public_key=key.line,
            comment=key.comment,
            now=int(time.time()),
        )
        if is_new:
            self.storage.record_event(
                telegram_user_id, "ssh_key_added", None, key.fingerprint
            )
        return SshKeyResult(
            key=key, is_new=is_new, state=self.sync_ssh_keys(telegram_user_id)
        )

    def sync_ssh_keys(self, telegram_user_id: int) -> str:
        """Install the keys that have not reached the cluster yet.

        Access comes first: without an approved request there is no account to
        put a key into, so the keys wait in the bot.
        """
        access = next(
            (
                item
                for item in self.storage.credentials_for(telegram_user_id)
                if item.host == CLUSTER_HOST
            ),
            None,
        )
        if access is None:
            return KEYS_WAIT_FOR_ACCESS
        waiting = [
            key
            for key in self.storage.ssh_keys_for(telegram_user_id)
            if key.installed_at is None
        ]
        if not waiting:
            return KEYS_INSTALLED
        try:
            self.provisioner.install_keys(
                CLUSTER_HOST, access.username, [key.public_key for key in waiting]
            )
        except ProvisioningError as error:
            self.storage.record_event(
                telegram_user_id,
                "ssh_key_install_failed",
                CLUSTER_HOST,
                type(error).__name__,
            )
            return KEYS_INSTALL_FAILED
        self.storage.mark_ssh_keys_installed(
            telegram_user_id,
            [key.fingerprint for key in waiting],
            now=int(time.time()),
        )
        self.storage.record_event(
            telegram_user_id, "ssh_key_installed", CLUSTER_HOST, str(len(waiting))
        )
        return KEYS_INSTALLED
