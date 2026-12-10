"""The brainlab1-3 cluster: key-only accounts made through the face-control helper."""

import subprocess
from pathlib import Path

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ed25519

from server_access_bot import provisioning
from server_access_bot.app import (
    keys_form_url,
    main_menu,
    server_dashboard_text,
    ssh_key_result_text,
)
from server_access_bot.domain import (
    Application,
    Profile,
    ProvisionedAccess,
    StoredSshKey,
)
from server_access_bot.provisioning import (
    CLUSTER_ACCOUNT_ABSENT,
    CLUSTER_ACCOUNT_EXISTS,
    CLUSTER_ACCOUNT_FORBIDDEN,
    CLUSTER_HOST,
    SSH_OPTIONS,
    ProvisioningError,
    SshProvisioner,
)
from server_access_bot.service import (
    KEYS_INSTALL_FAILED,
    KEYS_INSTALLED,
    KEYS_WAIT_FOR_ACCESS,
    AccessService,
    ValidationError,
)
from server_access_bot.ssh_keys import MAX_KEYS_PER_USER, SshKeyError
from server_access_bot.storage import Storage


def public_key(comment: str = "alice@laptop") -> str:
    line = (
        ed25519.Ed25519PrivateKey.generate()
        .public_key()
        .public_bytes(
            serialization.Encoding.OpenSSH, serialization.PublicFormat.OpenSSH
        )
        .decode()
    )
    return f"{line} {comment}"


def helper_answer(status: str, username: str = "alice") -> str:
    return (
        f"CLUSTER_STATUS={status}\nUsername: {username}\nUid: 2000\n"
        f"Connection: ssh {username}@93.175.31.112\nKeys-Added: 1\nKeys-Total: 1\n"
    )


class Run:
    """Stands in for subprocess.run and records what the bot asked ssh to do."""

    def __init__(self, *results: tuple[int, str, str]) -> None:
        self.results = list(results)
        self.commands: list[list[str]] = []
        self.inputs: list[str | None] = []

    def __call__(
        self, command: list[str], **kwargs: object
    ) -> subprocess.CompletedProcess[str]:
        self.commands.append(command)
        self.inputs.append(kwargs.get("input"))  # type: ignore[arg-type]
        code, stdout, stderr = (
            self.results.pop(0) if len(self.results) > 1 else self.results[0]
        )
        return subprocess.CompletedProcess(command, code, stdout, stderr)


# ---------------------------------------------------------------- provisioner


def test_new_account_is_created_with_the_keys_and_has_no_password() -> None:
    run = Run((0, helper_answer("CREATED"), ""))
    key = public_key()

    access = SshProvisioner(run=run).provision(CLUSTER_HOST, "alice", public_keys=[key])

    assert run.commands == [["ssh", *SSH_OPTIONS, "brainlab_cluster", "create-only", "alice"]]
    assert run.inputs == [f"{key}\n"]
    assert access == ProvisionedAccess(
        host=CLUSTER_HOST,
        username="alice",
        password=None,
        connection="ssh alice@93.175.31.112",
        group_url="",
        created=True,
    )


@pytest.mark.parametrize("status", ["EXISTS", "OCCUPIED"])
def test_account_creation_requires_a_new_account(status: str) -> None:
    run = Run((0, helper_answer(status), ""))

    with pytest.raises(ProvisioningError, match="already exists"):
        SshProvisioner(run=run).provision(CLUSTER_HOST, "alice")

    assert len(run.commands) == 1


def test_rejection_by_older_helper_does_not_fall_back_to_add() -> None:
    run = Run((64, "", "ERROR: unsupported operation"))

    with pytest.raises(ProvisioningError):
        SshProvisioner(run=run).provision(CLUSTER_HOST, "alice")

    assert run.commands == [["ssh", *SSH_OPTIONS, "brainlab_cluster", "create-only", "alice"]]


def test_account_state_distinguishes_free_taken_and_off_limits() -> None:
    answers = {
        "ABSENT": CLUSTER_ACCOUNT_ABSENT,
        "EXISTS": CLUSTER_ACCOUNT_EXISTS,
        "FORBIDDEN": CLUSTER_ACCOUNT_FORBIDDEN,
    }
    for status, expected in answers.items():
        run = Run((0, f"CLUSTER_STATUS={status}\nUsername: alice\n", ""))
        provisioner = SshProvisioner(run=run)

        assert provisioner.cluster_account_state("alice") == expected
        assert run.commands[0][-2:] == ["exists", "alice"]
        assert provisioner.username_available(CLUSTER_HOST, "alice") is (
            expected == CLUSTER_ACCOUNT_ABSENT
        )


def test_helper_refusal_of_an_admin_account_fails_provisioning() -> None:
    run = Run((77, "", "ERROR: administrator account\n"))

    with pytest.raises(ProvisioningError, match="off limits"):
        SshProvisioner(run=run).provision(CLUSTER_HOST, "shkodnik")


def test_helper_error_text_reaches_the_log_not_the_ssh_banner() -> None:
    run = Run((69, "", "Welcome to Ubuntu\nERROR: brainlab1 does not answer\n"))

    with pytest.raises(ProvisioningError) as error:
        SshProvisioner(run=run).provision(CLUSTER_HOST, "alice")

    assert str(error.value) == "brainlab_cluster: ERROR: brainlab1 does not answer"


def test_ssh_transport_failure_is_retried(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(provisioning.time, "sleep", lambda _seconds: None)
    run = Run((255, "", "connection reset"), (0, helper_answer("CREATED"), ""))

    access = SshProvisioner(run=run).provision(CLUSTER_HOST, "alice")

    assert access.created is True
    assert len(run.commands) == 2


def test_install_keys_adds_to_an_existing_account_only() -> None:
    run = Run((0, helper_answer("EXISTS"), ""))
    keys = [public_key("one"), public_key("two")]
    provisioner = SshProvisioner(run=run)

    provisioner.install_keys(CLUSTER_HOST, "alice", keys)
    provisioner.install_keys(CLUSTER_HOST, "alice", [])

    assert run.commands == [["ssh", *SSH_OPTIONS, "brainlab_cluster", "add-key", "alice"]]
    assert run.inputs == [f"{keys[0]}\n{keys[1]}\n"]
    with pytest.raises(ProvisioningError):
        provisioner.install_keys("brain_lab", "alice", keys)


@pytest.mark.parametrize("username", ["Alice", "alice;id", "-oProxyCommand=id", ""])
def test_user_name_never_reaches_ssh_unchecked(username: str) -> None:
    run = Run((0, helper_answer("CREATED"), ""))
    provisioner = SshProvisioner(run=run)

    with pytest.raises(ProvisioningError):
        provisioner.provision(CLUSTER_HOST, username)
    with pytest.raises(ProvisioningError):
        provisioner.cluster_account_state(username)
    assert run.commands == []


def test_key_with_a_line_break_is_not_sent() -> None:
    run = Run((0, helper_answer("EXISTS"), ""))

    with pytest.raises(ProvisioningError):
        SshProvisioner(run=run).install_keys(
            CLUSTER_HOST, "alice", [public_key() + '\ncommand="id" ssh-ed25519 AAAA']
        )
    assert run.commands == []


# -------------------------------------------------------------------- service


class ClusterProvisioner:
    def __init__(self, state: str = CLUSTER_ACCOUNT_ABSENT) -> None:
        self.state = state
        self.provisioned: list[tuple[str, str, tuple[str, ...]]] = []
        self.installed: list[tuple[str, tuple[str, ...]]] = []
        self.availability_checks: list[str] = []
        self.install_fails = False

    def username_available(self, host: str, username: str) -> bool:
        self.availability_checks.append(host)
        return host != CLUSTER_HOST or self.state == CLUSTER_ACCOUNT_ABSENT

    def cluster_account_state(self, username: str) -> str:
        return self.state

    def provision(
        self,
        host: str,
        username: str,
        *,
        full_name: str | None = None,
        owner_id: int | None = None,
        public_keys: tuple[str, ...] | list[str] = (),
    ) -> ProvisionedAccess:
        self.provisioned.append((host, username, tuple(public_keys)))
        return ProvisionedAccess(
            host=host,
            username=username,
            password=None if host == CLUSTER_HOST else "generated-secret",
            connection=f"ssh {username}@93.175.31.112",
            group_url="",
            created=host != CLUSTER_HOST or self.state == CLUSTER_ACCOUNT_ABSENT,
        )

    def install_keys(self, host: str, username: str, public_keys: list[str]) -> None:
        if self.install_fails:
            raise ProvisioningError("brainlab_cluster: exit code 255")
        self.installed.append((username, tuple(public_keys)))

    def acknowledge(self, host: str, username: str, *, owner_id: int) -> None:
        return None

    def reset_ipavlov_password(self, username: str) -> str:
        raise AssertionError("not used")


def cluster_service(
    tmp_path: Path, state: str = CLUSTER_ACCOUNT_ABSENT
) -> tuple[AccessService, ClusterProvisioner, Storage]:
    storage = Storage(tmp_path / "bot.sqlite3", b"0" * 32)
    storage.save_profile(Profile(101, "alice_tg", "Alice Smith", "Bob Jones"))
    provisioner = ClusterProvisioner(state)
    return AccessService(storage, provisioner), provisioner, storage


def application(*servers: str) -> Application:
    return Application(
        telegram_user_id=101,
        telegram_username="alice_tg",
        full_name="Alice Smith",
        server_username="alice",
        access_term="бессрочно",
        recommender="Bob Jones",
        activity="",
        servers=servers or (CLUSTER_HOST,),
    )


def test_keys_uploaded_before_approval_go_in_with_the_account(tmp_path: Path) -> None:
    service, provisioner, storage = cluster_service(tmp_path)
    first = service.add_ssh_key(101, public_key("laptop"))
    second = service.add_ssh_key(101, public_key("desktop"))

    assert first.state == second.state == KEYS_WAIT_FOR_ACCESS
    assert provisioner.installed == []

    accesses = service.submit(application())

    assert [(access.host, access.password, access.created) for access in accesses] == [
        (CLUSTER_HOST, None, True)
    ]
    assert provisioner.provisioned == [
        (CLUSTER_HOST, "alice", (first.key.line, second.key.line))
    ]
    assert all(key.installed_at is not None for key in storage.ssh_keys_for(101))
    assert service.sync_ssh_keys(101) == KEYS_INSTALLED


def test_existing_unbound_account_requires_manual_verification(tmp_path: Path) -> None:
    service, provisioner, storage = cluster_service(tmp_path, CLUSTER_ACCOUNT_EXISTS)

    with pytest.raises(ValidationError, match="уже занят"):
        service.submit(application(CLUSTER_HOST, "brain_lab"))

    assert provisioner.provisioned == []
    assert provisioner.installed == []
    assert storage.access_hosts_for(101) == ()


def test_system_or_admin_account_is_refused_before_anything_is_made(
    tmp_path: Path,
) -> None:
    service, provisioner, storage = cluster_service(
        tmp_path, CLUSTER_ACCOUNT_FORBIDDEN
    )

    with pytest.raises(ValidationError, match="администраторской"):
        service.submit(application(CLUSTER_HOST, "brain_lab"))

    assert provisioner.provisioned == []
    assert storage.access_hosts_for(101) == ()


def test_key_uploaded_after_access_is_installed_at_once(tmp_path: Path) -> None:
    service, provisioner, storage = cluster_service(tmp_path)
    service.submit(application())

    result = service.add_ssh_key(101, public_key("later"))

    assert result.is_new is True
    assert result.state == KEYS_INSTALLED
    assert provisioner.installed == [("alice", (result.key.line,))]
    assert storage.ssh_keys_for(101)[0].installed_at is not None


def test_same_key_twice_is_stored_once(tmp_path: Path) -> None:
    service, provisioner, storage = cluster_service(tmp_path)
    service.submit(application())
    line = public_key()

    first = service.add_ssh_key(101, line)
    again = service.add_ssh_key(101, line.rsplit(" ", 1)[0] + " other-comment")

    assert (first.is_new, again.is_new) == (True, False)
    assert len(storage.ssh_keys_for(101)) == 1
    assert len(provisioner.installed) == 1


def test_key_that_did_not_reach_the_cluster_is_retried(tmp_path: Path) -> None:
    service, provisioner, storage = cluster_service(tmp_path)
    service.submit(application())
    provisioner.install_fails = True

    result = service.add_ssh_key(101, public_key())

    assert result.state == KEYS_INSTALL_FAILED
    assert storage.ssh_keys_for(101)[0].installed_at is None

    provisioner.install_fails = False

    assert service.sync_ssh_keys(101) == KEYS_INSTALLED
    assert provisioner.installed == [("alice", (result.key.line,))]
    assert storage.ssh_keys_for(101)[0].installed_at is not None


def test_bad_key_and_too_many_keys_are_refused(tmp_path: Path) -> None:
    service, _provisioner, storage = cluster_service(tmp_path)

    with pytest.raises(SshKeyError):
        service.add_ssh_key(101, "-----BEGIN OPENSSH PRIVATE KEY-----")
    for index in range(MAX_KEYS_PER_USER):
        service.add_ssh_key(101, public_key(f"key{index}"))
    with pytest.raises(ValidationError, match="максимум"):
        service.add_ssh_key(101, public_key("one-too-many"))

    assert len(storage.ssh_keys_for(101)) == MAX_KEYS_PER_USER


def test_keys_of_one_user_never_reach_another(tmp_path: Path) -> None:
    service, provisioner, storage = cluster_service(tmp_path)
    storage.save_profile(Profile(202, "bob_tg", "Bob Jones", "Alice Smith"))
    service.add_ssh_key(202, public_key("bob"))
    own = service.add_ssh_key(101, public_key("alice")).key

    service.submit(application())

    assert provisioner.provisioned == [(CLUSTER_HOST, "alice", (own.line,))]
    assert storage.ssh_keys_for(202)[0].installed_at is None


def _events(storage: Storage) -> list[str]:
    with storage._connect() as db:
        return [str(row["event"]) for row in db.execute("SELECT event FROM audit_events")]


# ------------------------------------------------------------------ messages


def stored(comment: str, *, installed: bool) -> StoredSshKey:
    return StoredSshKey(
        fingerprint="SHA256:" + "A" * 43,
        key_type="ssh-ed25519",
        public_key=f"ssh-ed25519 AAAA {comment}",
        comment=comment,
        added_at=1796774400,
        installed_at=1796774500 if installed else None,
    )


def test_key_page_url_lists_what_the_bot_holds() -> None:
    url = keys_form_url(
        server_username="alice",
        ssh_keys=[stored("laptop", installed=True), stored("x" * 60, installed=False)],
        has_cluster_access=True,
    )

    assert url.startswith("https://shkodnik1917.github.io/ssh_websile/keys-form.html?")
    assert "username=alice" in url
    assert "access=1" in url
    # type, fingerprint, comment, date, installed flag; never the key itself
    assert "ED25519" in url and "laptop" in url and "2026-12-0" in url
    assert "AAAA+" not in url and "ssh-ed25519" not in url
    assert "x" * 25 not in url


def test_main_menu_carries_the_key_page() -> None:
    menu = main_menu(
        server_username="alice",
        existing_services=(CLUSTER_HOST,),
        ssh_keys=[stored("laptop", installed=True)],
    )

    button = menu.keyboard[2][0]
    assert button.text == "🔑 SSH-ключи"
    assert button.web_app is not None
    assert "keys-form.html?username=alice&keys=" in button.web_app.url
    assert "access=1" in button.web_app.url


def test_dashboard_shows_key_login_and_each_key_state() -> None:
    access = ProvisionedAccess(
        host=CLUSTER_HOST,
        username="alice",
        password=None,
        connection="ssh alice@93.175.31.112",
        group_url="",
        created=True,
    )

    text = server_dashboard_text(
        [access], ssh_keys=[stored("laptop", installed=True), stored("pc", installed=False)]
    )
    cluster = next(part for part in text.split("\n\n") if "Кластер BrainLab" in part)

    assert "<code>ssh alice@93.175.31.112</code>" in cluster
    assert "Пароль" not in cluster
    assert "srun --gres=gpu:1" in cluster
    assert "ED25519 laptop" in cluster and "на сервере" in cluster
    assert "ED25519 pc" in cluster and "ещё не установлен" in cluster

    without_keys = server_dashboard_text([access])

    assert "без ключа войти нельзя" in without_keys


def test_dashboard_without_access_says_the_keys_wait() -> None:
    text = server_dashboard_text([], ssh_keys=[stored("laptop", installed=False)])
    cluster = next(part for part in text.split("\n\n") if "Кластер BrainLab" in part)

    assert cluster.startswith("○")
    assert "Загружено SSH-ключей: 1" in cluster


def test_upload_answer_tells_what_happens_next(tmp_path: Path) -> None:
    service, provisioner, _storage = cluster_service(tmp_path)

    waiting = ssh_key_result_text(service.add_ssh_key(101, public_key()))
    service.submit(application())
    installed = ssh_key_result_text(service.add_ssh_key(101, public_key()))
    provisioner.install_fails = True
    failed = ssh_key_result_text(service.add_ssh_key(101, public_key()))

    assert "Ключ сохранён" in waiting and "Получить доступ" in waiting
    assert "можно подключаться" in installed
    assert "пока не попал" in failed
