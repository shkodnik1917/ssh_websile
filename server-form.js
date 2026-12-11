(() => {
    "use strict";

    const telegram = window.Telegram?.WebApp;
    const cloudStorage = telegram?.isVersionAtLeast?.("6.9")
        ? telegram.CloudStorage
        : null;
    const urlParameters = new URLSearchParams(window.location.search);
    const provider = urlParameters.get("kind");
    if (provider === "subscription") {
        initSubscriptionForm();
        return;
    }
    if (provider === "deepinfra" || provider === "openrouter") {
        initModelForm(provider);
        return;
    }
    const form = document.getElementById("server-form");
    const submitButton = document.getElementById("submit-button");
    const submitLabel = submitButton.querySelector("span");
    const accessDate = document.getElementById("access-date");
    const indefinite = document.getElementById("indefinite");
    const termError = document.getElementById("term-error");
    const serversError = document.getElementById("servers-error");
    const formError = document.getElementById("form-error");
    const activity = document.getElementById("activity");
    const activityCount = document.getElementById("activity-count");
    const serverUsername = document.getElementById("server-username");
    const requestedServer = urlParameters.get("server");
    const savedServerUsername = urlParameters.get("username");
    const existingServers = new Set(
        (urlParameters.get("existing") || "")
            .split(",")
            .filter(Boolean),
    );
    const storageKey = "brainlab_server_request_v1";
    let submitted = false;
    let touched = false;
    let saveTimer;

    telegram?.ready();
    telegram?.expand();

    const moscowDateParts = Object.fromEntries(
        new Intl.DateTimeFormat("en-US", {
            timeZone: "Europe/Moscow",
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
        })
            .formatToParts(new Date())
            .filter((part) => part.type !== "literal")
            .map((part) => [part.type, part.value]),
    );
    const todayIso = `${moscowDateParts.year}-${moscowDateParts.month}-${moscowDateParts.day}`;
    accessDate.min = todayIso;

    function loadDraft() {
        const finish = (rawDraft) => {
            let draft = null;
            try {
                draft = JSON.parse(rawDraft || "null");
            } catch {
                // Ignore a malformed cloud draft.
            }
            if (touched) {
                applyBotContext();
                return;
            }
            if (!draft) {
                applyBotContext();
                return;
            }
            if (typeof draft.server_username === "string") {
                serverUsername.value = draft.server_username.toLowerCase();
            }
            if (typeof draft.activity === "string") {
                activity.value = draft.activity;
                activityCount.textContent = String(activity.value.length);
            }
            if (draft.access_term === "бессрочно") {
                indefinite.checked = true;
                accessDate.disabled = true;
            } else if (
                typeof draft.access_term === "string"
                && draft.access_term >= todayIso
            ) {
                accessDate.value = draft.access_term;
            }
            if (Array.isArray(draft.servers)) {
                for (const input of form.querySelectorAll('input[name="servers"]')) {
                    input.checked = draft.servers.includes(input.value);
                }
            }
            applyBotContext();
        };
        if (!cloudStorage?.getItem) {
            finish(null);
            return;
        }
        cloudStorage.getItem(storageKey, (error, value) => {
            finish(error ? null : value);
        });
    }

    function saveDraft() {
        if (!cloudStorage?.setItem) {
            return;
        }
        cloudStorage.setItem(
            storageKey,
            JSON.stringify({
                server_username: serverUsername.value,
                access_term: indefinite.checked ? "бессрочно" : accessDate.value,
                activity: activity.value,
                servers: selectedServers(),
            }),
        );
    }

    function queueDraftSave() {
        window.clearTimeout(saveTimer);
        saveTimer = window.setTimeout(saveDraft, 250);
    }

    function applyBotContext() {
        if (
            savedServerUsername
            && /^[a-z_][a-z0-9_-]{0,31}$/.test(savedServerUsername)
        ) {
            serverUsername.value = savedServerUsername;
        }
        for (const input of form.querySelectorAll('input[name="servers"]')) {
            if (!existingServers.has(input.value)) {
                continue;
            }
            input.checked = true;
            input.disabled = true;
            input.closest(".server-card")?.setAttribute("aria-disabled", "true");
        }
        const requestedCheckbox = Array.from(
            form.querySelectorAll('input[name="servers"]'),
        ).find((input) => input.value === requestedServer);
        if (requestedCheckbox && !requestedCheckbox.disabled) {
            requestedCheckbox.checked = true;
        }
    }

    loadDraft();

    function selectedServers() {
        return Array.from(
            form.querySelectorAll('input[name="servers"]:checked:not(:disabled)'),
        )
            .map((input) => input.value);
    }

    function setError(element, message) {
        element.textContent = message;
    }

    function validateSelection(payload) {
        let valid = true;
        setError(termError, "");
        setError(serversError, "");
        formError.hidden = true;
        const servers = payload.servers;
        if (!payload.access_term) {
            setError(termError, "Укажите дату окончания или включите «Бессрочно».");
            valid = false;
        } else if (payload.access_term !== "бессрочно" && payload.access_term < todayIso) {
            setError(termError, "Дата окончания не может быть в прошлом.");
            valid = false;
        }
        if (servers.length === 0) {
            setError(serversError, "Выберите хотя бы один сервер.");
            valid = false;
        } else if (
            servers.includes("mlsub")
            && servers.length > 1
        ) {
            setError(
                serversError,
                "mlsub оформляется отдельной заявкой. Выберите mlsub без других серверов.",
            );
            valid = false;
        } else if (
            servers.includes("alibaba_ascend")
            && !/^[a-z][a-z0-9_-]{1,30}$/.test(payload.server_username)
        ) {
            serverUsername.setCustomValidity(
                "Для Alibaba ник должен начинаться с латинской буквы и содержать от 2 до 31 символа.",
            );
            serverUsername.reportValidity();
            valid = false;
        }
        return valid;
    }

    indefinite.addEventListener("change", () => {
        touched = true;
        accessDate.disabled = indefinite.checked;
        if (indefinite.checked) {
            accessDate.value = "";
            setError(termError, "");
        }
        queueDraftSave();
    });

    activity.addEventListener("input", () => {
        activityCount.textContent = String(activity.value.length);
    });

    serverUsername.addEventListener("input", () => {
        const lowered = serverUsername.value.toLowerCase();
        if (lowered !== serverUsername.value) {
            const caret = serverUsername.selectionStart;
            serverUsername.value = lowered;
            serverUsername.setSelectionRange(caret, caret);
        }
    });

    form.addEventListener("input", () => {
        touched = true;
        serverUsername.setCustomValidity("");
        formError.hidden = true;
        queueDraftSave();
    });

    form.addEventListener("change", () => {
        touched = true;
        serverUsername.setCustomValidity("");
        queueDraftSave();
    });

    form.addEventListener("submit", (event) => {
        event.preventDefault();
        if (submitted || !form.reportValidity()) {
            return;
        }
        const payload = {
            version: 1,
            kind: "server_request",
            server_username: serverUsername.value.trim().toLowerCase(),
            access_term: indefinite.checked ? "бессрочно" : accessDate.value,
            activity: activity.value.trim(),
            servers: selectedServers(),
        };
        if (!validateSelection(payload)) {
            return;
        }
        const data = JSON.stringify(payload);
        if (new TextEncoder().encode(data).length > 4096) {
            formError.textContent = "Ответы не помещаются в сообщение Telegram. Сократите описание задач.";
            formError.hidden = false;
            return;
        }
        if (!telegram?.sendData) {
            formError.textContent = "Откройте эту форму кнопкой внутри Telegram-бота.";
            formError.hidden = false;
            return;
        }
        window.clearTimeout(saveTimer);
        saveDraft();
        submitted = true;
        submitButton.disabled = true;
        submitLabel.textContent = "Отправляю…";
        telegram.sendData(data);
    });

    function initSubscriptionForm() {
        const template = document.getElementById("subscription-template");
        const form = template.content.firstElementChild.cloneNode(true);
        document.getElementById("server-form").replaceWith(form);
        document.getElementById("form-title").textContent = "Другие провайдеры";
        document.title = "BRAIn Lab — подписки";
        const fields = form.elements;
        const productSelect = fields.namedItem("product");
        const otherProvider = fields.namedItem("other_provider");
        const tariff = fields.namedItem("tariff");
        const expanded = urlParameters.get("subscription_version") === "2";
        if (expanded) {
            for (const [value, label] of [
                ["claude", "Claude"], ["grok", "Grok"], ["kimi", "Kimi"], ["other", "Другой провайдер"],
            ]) {
                productSelect.add(new Option(label, value));
            }
        }
        const lead = fields.namedItem("lead_id");
        const paymentDate = fields.namedItem("paid_on");
        const term = fields.namedItem("term_months");
        const card = form.querySelector("#subscription-account");
        const errorBox = form.querySelector("#subscription-error");
        const submit = form.querySelector("button[type=submit]");
        const leadKey = "brainlab_subscription_recommender_v1";
        let leadTouched = false;

        telegram?.ready();
        telegram?.expand();
        try {
            const options = JSON.parse(urlParameters.get("recommenders") || "[]");
            for (const option of options) {
                if (Number.isSafeInteger(option?.id) && option.id > 0 && typeof option.label === "string") {
                    lead.add(new Option(option.label, String(option.id)));
                }
            }
        } catch {
            // The bot supplies the eligible approvers each time the form opens.
        }
        if (lead.options.length < 2) {
            showError("Список рекомендателей пуст. Откройте заявку заново в боте.");
            submit.disabled = true;
            return;
        }

        function showError(text) {
            errorBox.textContent = text;
            errorBox.hidden = !text;
        }

        function updateFields() {
            const product = productSelect.value;
            const mode = fields.namedItem("mode").value;
            const yearly = term.querySelector('[value="12"]');
            yearly.disabled = !product || product === "chatgpt";
            otherProvider.required = expanded && product === "other";
            otherProvider.disabled = !otherProvider.required;
            otherProvider.closest("label").hidden = otherProvider.disabled;
            tariff.required = expanded && ["claude", "grok", "kimi", "other"].includes(product);
            tariff.disabled = !tariff.required;
            tariff.closest("label").hidden = tariff.disabled;
            tariff.placeholder = product === "grok" ? "Например, SuperGrok" : "Например, Pro";
            if (yearly.disabled) term.value = "1";
            card.hidden = mode !== "help";
            for (const input of card.querySelectorAll("input")) input.disabled = card.hidden;
            const dateRow = paymentDate.closest("label");
            dateRow.hidden = mode !== "self";
            paymentDate.required = !dateRow.hidden;
            paymentDate.disabled = dateRow.hidden;
        }

        function chooseLead(ids) {
            if (leadTouched) return;
            const choice = [...lead.options].find((option) => ids.includes(option.value));
            if (choice) lead.value = choice.value;
        }

        cloudStorage?.getItem(leadKey, (error, value) => {
            if (!error && value && [...lead.options].some((option) => option.value === value)) {
                chooseLead([value]);
            } else {
                loadProfileRecommenders(chooseLead);
            }
        });
        lead.addEventListener("change", () => {
            leadTouched = true;
            if (lead.value) cloudStorage?.setItem(leadKey, lead.value);
        });
        form.addEventListener("input", () => showError(""));
        form.addEventListener("change", updateFields);
        updateFields();

        form.addEventListener("submit", (event) => {
            event.preventDefault();
            if (submit.disabled || !form.reportValidity()) return;
            const payload = Object.fromEntries(
                Array.from(new FormData(form), ([key, value]) => [key, value.trim()]),
            );
            if (tariff.required && !payload.tariff || otherProvider.required && !payload.other_provider) {
                showError("Укажите название провайдера и тариф.");
                return;
            }
            if (payload.mode === "help" && !payload.account_email && !payload.account_nick) {
                showError("Укажите почту или ник аккаунта.");
                return;
            }
            const data = JSON.stringify({
                ...payload,
                version: 1, kind: "subscription_request", lead_id: Number(lead.value),
                term_months: Number(term.value),
            });
            if (!telegram?.sendData) {
                showError("Откройте эту форму кнопкой внутри Telegram-бота.");
                return;
            }
            if (new TextEncoder().encode(data).length > 4096) {
                showError("Сократите текст заявки и отправьте её снова.");
                return;
            }
            cloudStorage?.setItem(leadKey, lead.value);
            submit.disabled = true;
            submit.querySelector("span").textContent = "Отправляю…";
            telegram.sendData(data);
        });
    }

    function loadProfileRecommenders(apply) {
        cloudStorage?.getItem("brainlab_server_access_profile_v1", (error, rawDraft) => {
            if (error || !rawDraft) return;
            try {
                const { recommender_ids: ids } = JSON.parse(rawDraft);
                if (Array.isArray(ids)) apply(ids.map(String));
            } catch {
                // Older clients may have an empty draft.
            }
        });
    }

    function initModelForm(provider) {
        const isOpenRouter = provider === "openrouter";
        const title = isOpenRouter ? "OpenRouter" : "DeepInfra";
        const template = document.getElementById("deepinfra-template");
        const form = template.content.firstElementChild.cloneNode(true);
        document.getElementById("server-form").replaceWith(form);
        document.getElementById("form-title").textContent = "Доступ к " + title;
        document.title = "BRAIn Lab — доступ к " + title;
        form.querySelector("#deepinfra-recommender-title").textContent = "Рекомендатель";

        const fields = ["project", "activity", "model", "access_term", "monthly_limit"];
        const activity = form.elements.namedItem("activity");
        const activityCount = form.querySelector("#deepinfra-activity-count");
        const accessTerm = form.elements.namedItem("access_term");
        const monthlyLimit = form.elements.namedItem("monthly_limit");
        const model = form.elements.namedItem("model");
        const recommenders = form.querySelector("#deepinfra-recommenders");
        const formError = form.querySelector("#deepinfra-error");
        const submitButton = form.querySelector("button[type=submit]");
        const today = new Date().toISOString().slice(0, 10);
        const draftKey = "brainlab_" + provider + "_request_v1";
        let touched = false;

        telegram?.ready();
        telegram?.expand();
        accessTerm.min = today;

        if (urlParameters.get("recommender_version") !== "2") {
            showError("Список рекомендателей обновился. Закройте эту форму и откройте /" + provider + " в боте.");
            form.replaceChildren(formError);
            return;
        }

        if (isOpenRouter) {
            const catalogLink = model.parentElement.querySelector("a");
            catalogLink.href = "https://openrouter.ai/models";
            catalogLink.textContent = "каталога моделей OpenRouter";
            modelCatalogSuggestions(model);
        }

        let choices;
        try {
            choices = JSON.parse(urlParameters.get("rec") || "[]");
        } catch {
            choices = [];
        }
        choices = Array.isArray(choices) ? choices.filter((choice) =>
            Number.isSafeInteger(choice?.id) && choice.id > 0 && typeof choice.label === "string"
        ) : [];
        const preferred = urlParameters.get("preferred");
        for (const choice of choices) {
            const card = document.createElement("label");
            card.className = "server-card";
            const input = document.createElement("input");
            input.type = "radio";
            input.name = "recommender_id";
            input.value = String(choice.id);
            input.disabled = choice.is_applicant === true;
            input.required = !input.disabled;
            input.checked = !input.disabled && input.value === preferred;
            const check = document.createElement("span");
            check.className = "server-check";
            check.setAttribute("aria-hidden", "true");
            check.textContent = "✓";
            const name = document.createElement("b");
            name.textContent = input.disabled ? choice.label + " (вы)" : choice.label;
            card.append(input, check, name);
            recommenders.append(card);
        }

        function showError(text) {
            formError.textContent = text;
            formError.hidden = !text;
        }

        if (!recommenders.querySelector("input:enabled")) {
            showError("Список рекомендателей пуст. Откройте заявку заново в боте.");
            submitButton.disabled = true;
            return;
        }

        cloudStorage?.getItem(draftKey, (error, rawDraft) => {
            if (touched) return;
            let draft;
            if (error || !rawDraft) {
                preferProfileRecommender();
                return;
            }
            try {
                draft = JSON.parse(rawDraft);
            } catch {
                preferProfileRecommender();
                return;
            }
            for (const field of fields) {
                if (typeof draft?.[field] === "string" && (field !== "access_term" || draft[field] >= today)) {
                    form.elements.namedItem(field).value = draft[field];
                }
            }
            const saved = [...recommenders.querySelectorAll("input:enabled")].find(
                (choice) => Number(choice.value) === draft?.recommender_id,
            );
            if (saved) {
                saved.checked = true;
            } else {
                preferProfileRecommender();
            }
            activityCount.textContent = String(activity.value.length);
        });

        function preferProfileRecommender() {
            loadProfileRecommenders((ids) => {
                if (touched) return;
                const preferredChoice = [...recommenders.querySelectorAll("input:enabled")].find(
                    (choice) => ids.includes(choice.value),
                );
                if (preferredChoice) preferredChoice.checked = true;
            });
        }

        function fieldValues() {
            return Object.fromEntries(fields.map((field) => [field, form.elements.namedItem(field).value.trim()]));
        }

        let saveTimer;
        form.addEventListener("input", (event) => {
            touched = true;
            event.target.setCustomValidity("");
            activityCount.textContent = String(activity.value.length);
            showError("");
            if (cloudStorage) {
                window.clearTimeout(saveTimer);
                saveTimer = window.setTimeout(() => {
                    const recommender = recommenders.querySelector("input:checked");
                    cloudStorage.setItem(draftKey, JSON.stringify({
                        ...fieldValues(),
                        recommender_id: recommender ? Number(recommender.value) : null,
                    }));
                }, 250);
            }
        });

        form.addEventListener("submit", (event) => {
            event.preventDefault();
            if (submitButton.disabled) {
                return;
            }
            const payload = fieldValues();
            const modelPattern = isOpenRouter
                ? /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+(?::[A-Za-z0-9._-]+)?$/
                : /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
            model.setCustomValidity(modelPattern.test(payload.model) && !(isOpenRouter && payload.model.startsWith("openrouter/"))
                ? "" : "Укажите ID модели в формате provider/model.");
            monthlyLimit.setCustomValidity(/^[0-9]{1,9}(?:[.,][0-9]{1,2})?$/.test(payload.monthly_limit)
                && Number(payload.monthly_limit.replace(",", ".")) > 0
                ? "" : "Укажите сумму больше нуля с точностью до центов.");
            if (!payload.project || !form.reportValidity()) {
                showError("Проверьте обязательные поля заявки.");
                return;
            }
            const data = JSON.stringify({
                version: 1,
                kind: provider + "_request",
                ...payload,
                recommender_id: Number(recommenders.querySelector("input:checked").value),
            });
            if (new TextEncoder().encode(data).length > 4096) {
                showError("Укоротите описание задач. Заявка не помещается в сообщение Telegram.");
                return;
            }
            if (!telegram?.sendData) {
                showError("Откройте эту форму кнопкой внутри Telegram-бота.");
                return;
            }
            window.clearTimeout(saveTimer);
            cloudStorage?.setItem(draftKey, JSON.stringify({
                ...payload,
                recommender_id: Number(recommenders.querySelector("input:checked").value),
            }));
            submitButton.disabled = true;
            submitButton.querySelector("span").textContent = "Отправляю…";
            telegram.sendData(data);
        });
    }

    async function modelCatalogSuggestions(input) {
        try {
            const response = await fetch("https://openrouter.ai/api/v1/models", {
                credentials: "omit",
                referrerPolicy: "no-referrer",
            });
            if (!response.ok) {
                return;
            }
            const { data } = await response.json();
            if (!Array.isArray(data)) {
                return;
            }
            const list = document.createElement("datalist");
            list.id = "openrouter-models";
            const ids = data.map((item) => item?.id).filter((id) =>
                typeof id === "string" && !id.startsWith("openrouter/")
            );
            for (const id of [...new Set(ids)].sort()) {
                const option = document.createElement("option");
                option.value = id;
                list.append(option);
            }
            if (list.children.length) {
                input.after(list);
                input.setAttribute("list", list.id);
            }
        } catch {
            // The catalog link and manual model ID still work.
        }
    }
})();
