(() => {
    "use strict";

    const telegram = window.Telegram?.WebApp;
    const form = document.getElementById("keys-form");
    const submitButton = document.getElementById("submit-button");
    const submitLabel = submitButton.querySelector("span");
    const serverUsername = document.getElementById("server-username");
    const accessHint = document.getElementById("access-hint");
    const keyList = document.getElementById("key-list");
    const keysEmpty = document.getElementById("keys-empty");
    const keyFile = document.getElementById("key-file");
    const publicKey = document.getElementById("public-key");
    const keyError = document.getElementById("key-error");
    const formError = document.getElementById("form-error");
    const urlParameters = new URLSearchParams(window.location.search);
    const savedUsername = urlParameters.get("username");
    const hasAccess = urlParameters.get("access") === "1";
    const maxKeys = 10;
    const maxKeyFileBytes = 16384;
    const keyPattern = /^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(256|384|521)|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com) [A-Za-z0-9+/]+={0,3}( .*)?$/;
    let submitted = false;

    telegram?.ready();
    telegram?.expand();

    // What the bot holds, as it was when the menu was last sent:
    // [type, fingerprint, comment, date added, installed (1/0)] per key.
    function storedKeys() {
        try {
            const parsed = JSON.parse(urlParameters.get("keys") || "[]");
            return Array.isArray(parsed)
                ? parsed.filter((item) => Array.isArray(item) && item.length >= 5)
                : [];
        } catch {
            return [];
        }
    }

    const keys = storedKeys();

    if (savedUsername && /^[a-z_][a-z0-9_-]{0,31}$/.test(savedUsername)) {
        serverUsername.value = savedUsername;
    }
    accessHint.textContent = hasAccess
        ? "Доступ к кластеру есть: новый ключ попадёт на сервер сразу."
        : "Доступа к кластеру пока нет. Ключ сохранится в боте и установится сам, когда заявку одобрят.";

    function keyStateText(installed) {
        if (installed) {
            return "на сервере";
        }
        return hasAccess ? "ещё не установлен" : "ждёт выдачи доступа";
    }

    for (const [type, fingerprint, comment, added, installed] of keys) {
        const item = document.createElement("li");
        item.className = "key-item";
        const title = document.createElement("b");
        title.textContent = comment ? `${type} · ${comment}` : String(type);
        const print = document.createElement("code");
        print.textContent = `SHA256:${fingerprint}`;
        const meta = document.createElement("small");
        meta.textContent = `добавлен ${added} · ${keyStateText(Boolean(installed))}`;
        if (installed) {
            item.classList.add("key-installed");
        }
        item.append(title, print, meta);
        keyList.append(item);
    }
    keysEmpty.hidden = keys.length > 0;

    function setKeyError(message) {
        keyError.textContent = message;
    }

    // The bot and the server check the key again; this only catches the
    // mistakes people actually make, before the form closes.
    function validateKey(text) {
        if (!text) {
            return "Вставьте публичный ключ или выберите файл .pub.";
        }
        if (text.includes("PRIVATE KEY")) {
            return "Это приватный ключ. Его нельзя никому отправлять. Нужен файл с расширением .pub.";
        }
        if (/[\r\n]/.test(text)) {
            return "Нужен один ключ одной строкой: содержимое файла .pub.";
        }
        if (!keyPattern.test(text)) {
            return "Это не похоже на публичный ключ OpenSSH. Строка должна начинаться с типа, например ssh-ed25519.";
        }
        if (keys.length >= maxKeys) {
            return `Уже загружено ${maxKeys} ключей, это максимум.`;
        }
        return "";
    }

    keyFile.addEventListener("change", () => {
        const file = keyFile.files?.[0];
        if (!file) {
            return;
        }
        if (file.size > maxKeyFileBytes) {
            setKeyError("Файл слишком большой для публичного ключа. Выберите файл .pub.");
            keyFile.value = "";
            return;
        }
        const reader = new FileReader();
        reader.addEventListener("load", () => {
            const text = String(reader.result || "").trim();
            if (text.includes("PRIVATE KEY")) {
                // Never put a private key on screen or into the form.
                publicKey.value = "";
                setKeyError(validateKey(text));
            } else {
                publicKey.value = text;
                setKeyError(validateKey(text));
            }
            keyFile.value = "";
        });
        reader.addEventListener("error", () => {
            setKeyError("Не удалось прочитать файл. Вставьте ключ текстом.");
        });
        reader.readAsText(file);
    });

    publicKey.addEventListener("input", () => {
        setKeyError("");
        formError.hidden = true;
    });

    form.addEventListener("submit", (event) => {
        event.preventDefault();
        if (submitted) {
            return;
        }
        const text = publicKey.value.trim();
        const problem = validateKey(text);
        setKeyError(problem);
        if (problem) {
            return;
        }
        const data = JSON.stringify({
            version: 1,
            kind: "ssh_key",
            public_key: text,
        });
        if (new TextEncoder().encode(data).length > 4096) {
            formError.textContent = "Ключ не помещается в сообщение Telegram. Создайте ключ ed25519: ssh-keygen -t ed25519";
            formError.hidden = false;
            return;
        }
        if (!telegram?.sendData) {
            formError.textContent = "Откройте эту страницу кнопкой внутри Telegram-бота.";
            formError.hidden = false;
            return;
        }
        submitted = true;
        submitButton.disabled = true;
        submitLabel.textContent = "Отправляю…";
        telegram.sendData(data);
    });
})();
