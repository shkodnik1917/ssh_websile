(() => {
    "use strict";

    const telegram = window.Telegram?.WebApp;
    const cloudStorage = telegram?.isVersionAtLeast?.("6.9")
        ? telegram.CloudStorage
        : null;
    const urlParameters = new URLSearchParams(window.location.search);
    const provider = urlParameters.get("kind");
    const receiptApi = "https://93-175-31-112.sslip.io:9445/-/access-bot";
    const receiptLimit = 10 * 1024 * 1024;
    if (provider === "subscription_payment" || provider === "subscription_receipts") {
        initReceiptPage(provider);
        return;
    }
    if (provider === "subscription") {
        initSubscriptionForm();
        return;
    }
    if (provider === "deepinfra" || provider === "openrouter") {
        if (urlParameters.get("keys") === "1") {
            initModelKeys(provider);
        } else {
            initModelForm(provider);
        }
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
        const version = urlParameters.get("subscription_version");
        const budgetEnabled = version === "5";
        const payerSelection = version === "4" || budgetEnabled;
        const uploadEnabled = version === "3" || payerSelection;
        const expanded = version === "2" || uploadEnabled;
        if (expanded) {
            for (const [value, label] of [
                ["claude", "Claude"], ["grok", "Grok"], ["kimi", "Kimi"], ["other", "Другой провайдер"],
            ]) {
                productSelect.add(new Option(label, value));
            }
        }
        const lead = fields.namedItem("lead_id");
        const paymentDate = fields.namedItem("paid_on");
        const payer = fields.namedItem("receipt_payer");
        const leadRow = lead.closest("label");
        const payerRow = payer.closest("label");
        const term = fields.namedItem("term_months");
        const card = form.querySelector("#subscription-account");
        const errorBox = form.querySelector("#subscription-error");
        const submit = form.querySelector("button[type=submit]");
        const leadKey = "brainlab_subscription_recommender_v1";
        const budget = form.querySelector("#subscription-budget");
        const sharesHost = form.querySelector("#subscription-shares");
        const sharesTotal = form.querySelector("#subscription-share-total");
        const addShareButton = form.querySelector("#subscription-add-share");
        const usdField = fields.namedItem("budget_usd");
        const usdRow = usdField.closest("label");
        const currencyField = fields.namedItem("currency");
        const amountField = fields.namedItem("amount");
        const applicantsId = Number(urlParameters.get("actor"));
        let leadTouched = false;
        let roster = [];
        const receiptSlot = form.querySelector("#subscription-receipts");
        const attachments = uploadEnabled ? initReceiptFiles(receiptSlot, showError) : null;
        if (uploadEnabled) {
            form.querySelector("#self-receipt-note").textContent = "Добавьте чеки в этой форме";
        }

        telegram?.ready();
        telegram?.expand();
        try {
            const options = JSON.parse(urlParameters.get("recommenders") || "[]");
            roster = options.filter((option) => Number.isSafeInteger(option?.id) && option.id > 0 && typeof option.label === "string");
            if (payerSelection) {
                payer.add(new Option("Я оплатил(а) сам(а)", "self"));
                const payers = JSON.parse(urlParameters.get("payers") || "{}");
                for (const [id, label] of Object.entries(payers)) {
                    if (/^[0-9]{1,24}$/.test(id) && typeof label === "string") {
                        payer.add(new Option(label, id));
                    }
                }
                if (budgetEnabled) payer.value = "self";
            }
            for (const option of options) {
                if (Number.isSafeInteger(option?.id) && option.id > 0 && typeof option.label === "string") {
                    lead.add(new Option(option.label, String(option.id)));
                }
            }
        } catch {
            // The bot supplies the eligible approvers each time the form opens.
        }
        if (budgetEnabled) {
            fields.namedItem("mode").value = "self";
            form.querySelector(".server-grid").hidden = true;
            document.getElementById("form-title").textContent = "Учесть оплаченный чек";
            submit.querySelector("span").textContent = "Сохранить чек";
        }
        if (lead.options.length < 2 && (!payerSelection || budgetEnabled)) {
            showError("Список рекомендателей пуст. Откройте заявку заново в боте.");
            submit.disabled = true;
            return;
        }

        function showError(text) {
            errorBox.textContent = text;
            errorBox.hidden = !text;
        }

        function readShares() {
            return [...sharesHost.children].map((row) => ({
                lead_id: Number(row.querySelector("select").value),
                percent: Number(row.querySelector("input").value),
            }));
        }

        function moneyCents(value) {
            const normalized = value.trim().replace(",", ".");
            if (!/^\d+(?:\.\d{1,2})?$/.test(normalized)) return 0;
            const [whole, fraction = ""] = normalized.split(".");
            return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
        }

        function updateShares() {
            const shares = readShares();
            const sum = shares.reduce((total, share) => total + share.percent, 0);
            const ids = new Set(shares.map(({ lead_id }) => lead_id).filter(Boolean));
            const total = moneyCents(currencyField.value === "USD" ? amountField.value : usdField.value);
            const ranked = shares.map((share) => ({
                ...share, cents: Math.floor(total * share.percent / 100), remainder: (total * share.percent) % 100,
            }));
            if (sum === 100) {
                let left = total - ranked.reduce((cents, share) => cents + share.cents, 0);
                for (const share of [...ranked].sort((a, b) => b.remainder - a.remainder || a.lead_id - b.lead_id)) {
                    if (left === 0) break;
                    share.cents += 1;
                    left -= 1;
                }
            }
            [...sharesHost.children].forEach((row, index) => {
                const select = row.querySelector("select");
                for (const option of select.options) {
                    const id = Number(option.value);
                    option.disabled = id > 0 && id !== shares[index].lead_id && ids.has(id);
                }
                row.querySelector("output").textContent = total > 0 && shares[index].percent
                    ? new Intl.NumberFormat("ru", { style: "currency", currency: "USD" }).format(ranked[index].cents / 100)
                    : "";
            });
            sharesTotal.textContent = `Распределено ${sum}% из 100%`;
            addShareButton.disabled = shares.length >= Math.min(6, roster.length);
        }

        function addShare(id = 0, percent = 0) {
            const row = document.createElement("div");
            row.className = "budget-share";
            const person = document.createElement("label");
            person.className = "field";
            const personTitle = document.createElement("span");
            personTitle.textContent = "Рекомендатель";
            const select = document.createElement("select");
            select.required = true;
            select.add(new Option("Выберите из списка", ""));
            for (const option of roster) {
                select.add(new Option(option.id === applicantsId ? option.label + " (я)" : option.label, String(option.id)));
            }
            select.value = id ? String(id) : "";
            person.append(personTitle, select);
            const part = document.createElement("label");
            part.className = "field";
            const partTitle = document.createElement("span");
            partTitle.textContent = "Доля, %";
            const input = document.createElement("input");
            input.type = "number";
            input.inputMode = "numeric";
            input.min = "1";
            input.max = "100";
            input.step = "1";
            input.required = true;
            if (percent) input.value = String(percent);
            part.append(partTitle, input);
            const output = document.createElement("output");
            output.className = "section-hint";
            const remove = document.createElement("button");
            remove.type = "button";
            remove.className = "model-key-button";
            remove.textContent = "Убрать";
            remove.addEventListener("click", () => {
                row.remove();
                if (!sharesHost.children.length) addShare(0, 100);
                updateShares();
            });
            row.append(person, part, output, remove);
            sharesHost.append(row);
            updateShares();
        }

        if (budgetEnabled) {
            let preferred = [];
            try {
                const saved = JSON.parse(urlParameters.get("preferred") || "[]");
                preferred = [...new Set(saved)].filter((id) => roster.some((option) => option.id === id)).slice(0, 6);
            } catch {
                // A missing preference leaves the recommender to be selected in the form.
            }
            if (!preferred.length && roster.some((option) => option.id === applicantsId)) preferred = [applicantsId];
            if (preferred.length) {
                const share = Math.floor(100 / preferred.length);
                preferred.forEach((id, index) => addShare(id, share + (index < 100 % preferred.length ? 1 : 0)));
            } else {
                addShare(0, 100);
            }
            addShareButton.addEventListener("click", () => {
                const sum = readShares().reduce((total, share) => total + share.percent, 0);
                addShare(0, Math.max(0, 100 - sum));
            });
            form.addEventListener("input", updateShares);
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
            receiptSlot.hidden = !uploadEnabled || mode !== "self";
            const asksForPayer = payerSelection && mode === "self";
            payerRow.hidden = !asksForPayer;
            payer.disabled = !asksForPayer;
            payer.required = asksForPayer;
            leadRow.hidden = asksForPayer;
            lead.disabled = asksForPayer;
            lead.required = !asksForPayer;
            const heading = form.querySelector("#subscription-approval");
            heading.textContent = budgetEnabled ? "Из чьих бюджетов учесть чек" : (asksForPayer ? "О платеже" : "Согласование");
            budget.hidden = !budgetEnabled;
            usdRow.hidden = !budgetEnabled || !currencyField.value || currencyField.value === "USD";
            usdField.disabled = usdRow.hidden;
            usdField.required = !usdRow.hidden;
            if (budgetEnabled) updateShares();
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

        form.addEventListener("submit", async (event) => {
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
            const budgetShares = budgetEnabled ? readShares() : [];
            if (budgetEnabled && (budgetShares.reduce((sum, share) => sum + share.percent, 0) !== 100
                || new Set(budgetShares.map((share) => share.lead_id)).size !== budgetShares.length)) {
                showError("Выберите разных рекомендателей. Сумма долей должна быть 100%.");
                return;
            }
            const data = JSON.stringify({
                ...payload,
                version: 1, kind: "subscription_request", lead_id: lead.disabled ? 0 : Number(lead.value),
                term_months: Number(term.value),
                ...(budgetEnabled ? { budget_shares: budgetShares } : {}),
            });
            if (uploadEnabled) {
                if (payload.mode === "self" && !attachments.length) {
                    showError("Приложите хотя бы один чек.");
                    return;
                }
                if (!lead.disabled) cloudStorage?.setItem(leadKey, lead.value);
                await sendReceiptForm(form, submit, showError, "/subscriptions", data,
                    payload.mode === "self" ? attachments : []);
                return;
            }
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

    function initReceiptFiles(slot, showError) {
        const control = document.getElementById("receipt-files-template").content.cloneNode(true);
        slot.replaceChildren(control);
        const input = slot.querySelector('input[type="file"]');
        const list = slot.querySelector("ul");
        const files = [];
        const formatSize = (size) => new Intl.NumberFormat("ru", { maximumFractionDigits: 1 })
            .format(size / 1024 / 1024) + " МБ";

        function redraw() {
            list.replaceChildren(...files.map((file, index) => {
                const row = document.createElement("li");
                const title = document.createElement("span");
                title.textContent = file.name + " · " + formatSize(file.size);
                const remove = document.createElement("button");
                remove.type = "button";
                remove.textContent = "Удалить";
                remove.setAttribute("aria-label", "Удалить " + file.name);
                remove.addEventListener("click", () => {
                    files.splice(index, 1);
                    showError("");
                    redraw();
                });
                row.append(title, remove);
                return row;
            }));
        }

        input.addEventListener("change", () => {
            const picked = [...input.files];
            input.value = "";
            if (picked.some((file) => !file.size || !/\.(pdf|jpg|jpeg|png|webp|heic|heif)$/i.test(file.name)
                    && !/^(application\/pdf|image\/(jpeg|png|webp|heic|heif))$/i.test(file.type))) {
                showError("Подойдут PDF, JPEG, PNG, WebP и HEIC.");
                return;
            }
            const combined = [...files];
            for (const file of picked) {
                if (!combined.some((previous) => previous.name === file.name && previous.size === file.size
                        && previous.lastModified === file.lastModified)) {
                    combined.push(file);
                }
            }
            if (combined.length > 6 || combined.reduce((total, file) => total + file.size, 0) > receiptLimit) {
                showError("Можно приложить до 6 файлов размером до 10 МБ суммарно.");
                return;
            }
            files.splice(0, files.length, ...combined);
            showError("");
            redraw();
        });
        return files;
    }

    async function receiptRequest(path, body) {
        if (!telegram?.initData) throw new Error("Откройте форму из личного чата с ботом.");
        let response;
        try {
            response = await fetch(receiptApi + path, {
                method: body ? "POST" : "GET",
                body,
                credentials: "omit",
                cache: "no-store",
                headers: { "X-Telegram-Init-Data": telegram.initData },
            });
        } catch {
            throw new Error("Сервис сейчас недоступен. Попробуйте ещё раз.");
        }
        if (!response.ok) {
            const details = await response.json().catch(() => null);
            throw new Error(details?.error || "Не удалось сохранить данные. Попробуйте ещё раз.");
        }
        return response;
    }

    async function sendReceiptForm(form, submit, showError, path, payload, files) {
        const body = new FormData();
        body.set("payload", payload);
        for (const file of files) body.append("receipt", file);
        const caption = submit.querySelector("span");
        const previous = caption.textContent;
        const controls = [...form.querySelectorAll("input, select, textarea, button")].filter((control) => !control.disabled);
        for (const control of controls) control.disabled = true;
        caption.textContent = files.length ? "Загружаю чеки…" : "Отправляю…";
        showError("");
        try {
            const { message } = await (await receiptRequest(path, body)).json();
            const result = document.createElement("div");
            result.className = "receipt-success";
            result.setAttribute("role", "status");
            result.textContent = message;
            const close = document.createElement("button");
            close.type = "button";
            close.className = "submit-button";
            close.textContent = "Готово";
            close.addEventListener("click", () => telegram?.close());
            form.replaceWith(result, close);
        } catch (error) {
            showError(error.message);
            caption.textContent = previous;
            for (const control of controls) control.disabled = false;
        }
    }

    async function initReceiptPage(kind) {
        const isPayment = kind === "subscription_payment";
        const template = document.getElementById(isPayment ? "receipt-payment-template" : "receipt-view-template");
        const panel = template.content.firstElementChild.cloneNode(true);
        document.getElementById("server-form").replaceWith(panel);
        const title = isPayment ? "Подтвердить оплату" : "Чеки";
        document.getElementById("form-title").textContent = title;
        document.title = title + " · BRAIn Lab";
        telegram?.ready();
        telegram?.expand();
        const errorBox = panel.querySelector(".form-error");
        const showError = (text) => {
            errorBox.textContent = text;
            errorBox.hidden = !text;
        };
        const id = urlParameters.get("request_id") || "";
        if (!/^[A-Za-z0-9_-]{1,48}$/.test(id)) {
            showError("Откройте заявку заново в боте.");
            return;
        }
        const path = (isPayment ? "/payments/" : "/receipts/") + id;
        try {
            const summary = await (await receiptRequest(path)).json();
            panel.querySelector(".receipt-product").textContent = summary.product;
            if (isPayment) {
                const submit = panel.querySelector("button[type=submit]");
                const files = initReceiptFiles(panel.querySelector(".receipt-slot"), showError);
                panel.querySelector(".receipt-amount-label").textContent = "Фактическая сумма, " + summary.currency;
                panel.elements.namedItem("amount").placeholder = "До " + summary.maximum;
                submit.disabled = false;
                panel.addEventListener("submit", async (event) => {
                    event.preventDefault();
                    if (submit.disabled || !panel.reportValidity()) return;
                    if (!files.length) {
                        showError("Приложите хотя бы один чек.");
                        return;
                    }
                    const payload = JSON.stringify(Object.fromEntries(new FormData(panel)));
                    await sendReceiptForm(panel, submit, showError, path, payload, files);
                });
            } else {
                const list = panel.querySelector("ul");
                for (const [index, file] of summary.files.entries()) {
                    const row = document.createElement("li");
                    const name = document.createElement("span");
                    name.textContent = file.name;
                    const save = document.createElement("button");
                    save.type = "button";
                    save.textContent = "Скачать";
                    save.addEventListener("click", async () => {
                        save.disabled = true;
                        showError("");
                        try {
                            const blob = await (await receiptRequest(path + "/" + index)).blob();
                            const link = document.createElement("a");
                            link.href = URL.createObjectURL(blob);
                            link.download = file.name;
                            document.body.append(link);
                            link.click();
                            link.remove();
                            setTimeout(() => URL.revokeObjectURL(link.href), 2000);
                        } catch (error) {
                            showError(error.message);
                        } finally {
                            save.disabled = false;
                        }
                    });
                    row.append(name, save);
                    list.append(row);
                }
            }
        } catch (error) {
            showError(error.message);
        }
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

    async function initModelKeys(provider) {
        const title = provider === "openrouter" ? "OpenRouter" : "DeepInfra";
        const requestedView = urlParameters.get("view");
        const view = ["new", "extend"].includes(requestedView) ? requestedView : null;
        const requestedKey = view === "extend" ? urlParameters.get("request") : null;
        const path = "/models/" + provider + (requestedKey ? "?request=" + encodeURIComponent(requestedKey) : "");
        const template = document.getElementById("model-keys-template");
        const root = template.content.firstElementChild.cloneNode(true);
        document.getElementById("server-form").replaceWith(root);
        const heading = document.getElementById("form-title");
        heading.textContent = view === "new" ? `Новый ключ ${title}` : (view === "extend" ? `Модели ключа ${title}` : title);
        document.title = "BRAIn Lab · " + heading.textContent;
        if (view) root.querySelector("#model-keys-title").hidden = true;
        telegram?.ready();
        telegram?.expand();

        const result = root.querySelector(".model-keys-result");
        const cards = root.querySelector(".model-keys-list");
        const actions = root.querySelector(".model-keys-actions");
        const mount = root.querySelector(".model-keys-mount");
        const date = (seconds) => new Date(seconds * 1000).toLocaleDateString("ru-RU", { timeZone: "UTC" });
        const usd = (cents) => (cents / 100).toLocaleString("ru-RU", {
            style: "currency", currency: "USD", currencyDisplay: "code",
        });
        const text = (tag, value, className = "") => {
            const node = document.createElement(tag);
            node.textContent = value;
            if (className) node.className = className;
            return node;
        };
        function button(label, action) {
            const element = text("button", label, "model-key-button");
            element.type = "button";
            element.addEventListener("click", action);
            return element;
        }
        async function submit(data) {
            return (await receiptRequest(path, JSON.stringify(data))).json();
        }
        async function keyAction(element) {
            element.disabled = true;
            try {
                const { message } = await submit({ action: "key" });
                await reload(message);
            } catch (error) {
                result.textContent = error.message;
                element.disabled = false;
            }
        }
        function extensionForm(data) {
            const form = root.querySelector("template").content.firstElementChild.cloneNode(true);
            const select = form.elements.namedItem("recommender_id");
            for (const choice of data.recommenders) {
                select.add(new Option(choice.label, String(choice.id)));
            }
            if (data.preferred.length && data.recommenders.some((item) => item.id === data.preferred[0])) {
                select.value = String(data.preferred[0]);
            }
            const catalog = form.querySelector("a");
            catalog.href = provider === "openrouter" ? "https://openrouter.ai/models" : "https://deepinfra.com/models";
            const send = form.querySelector("button");
            form.addEventListener("submit", async (event) => {
                event.preventDefault();
                if (send.disabled) return;
                const models = form.elements.namedItem("models").value.split(/[\n,]+/).map((value) => value.trim()).filter(Boolean);
                if (models.length < 1 || models.length > 6) {
                    result.textContent = "Укажите от одной до шести моделей.";
                    return;
                }
                send.disabled = true;
                try {
                    const { message } = await submit({ action: "extend", models, recommender_id: Number(select.value) });
                    if (view) form.hidden = true;
                    await reload(message);
                } catch (error) {
                    result.textContent = error.message;
                    send.disabled = false;
                }
            });
            mount.replaceChildren(form);
            if (!view) form.elements.namedItem("models").focus();
        }
        async function reload(message = "") {
            result.textContent = message || "Загружаю ключи…";
            try {
                const data = await (await receiptRequest(path)).json();
                result.textContent = message;
                if (view && message) return;
                render(data);
            } catch (error) {
                result.textContent = error.message;
                if (!actions.children.length) actions.append(button("Повторить", () => reload()));
            }
        }
        function render(data) {
            cards.replaceChildren();
            actions.replaceChildren();
            mount.replaceChildren();
            if (view === "new") {
                if (data.new_allowed === false) {
                    result.textContent = `У вас уже есть действующая заявка на ${title}. Откройте ${title} в боте, чтобы получить ключ или добавить модели.`;
                    return;
                }
                if (!data.recommenders.length) {
                    result.textContent = "Список рекомендателей сейчас недоступен.";
                    return;
                }
                initModelForm(provider, { mount, choices: data.recommenders, preferred: data.preferred, submit, reload });
                return;
            }
            if (view === "extend") {
                const active = data.active;
                if (!requestedKey || !active || active.request_id !== requestedKey || active.status !== "approved") {
                    result.textContent = "Откройте нужный ключ из личного чата с ботом.";
                    return;
                }
                const context = document.createElement("article");
                context.className = "model-key-card";
                const models = data.keys.find((key) => key.status === "active")?.models || [active.model];
                context.append(text("h3", active.project), text("p", usd(active.limit_cents) + " в месяц"));
                context.append(text("p", models.join(", ")));
                cards.append(context);
                if (active.pending_models.length) {
                    result.textContent = "На согласовании — " + active.pending_models.join(", ");
                    return;
                }
                if (!data.recommenders.length) {
                    result.textContent = "Список рекомендателей сейчас недоступен.";
                    return;
                }
                extensionForm(data);
                return;
            }
            const labels = { active: "Действует", expired: "Истёк", revoked: "Отозван" };
            for (const key of data.keys) {
                const card = document.createElement("article");
                card.className = "model-key-card";
                const heading = document.createElement("header");
                heading.append(text("h3", key.project), text("span", labels[key.status], "model-key-status"));
                card.append(heading, text("p", key.period + " · " + usd(key.limit_cents) + " в месяц"));
                card.append(text("p", "Действует до " + date(key.expires_at - 1) + " UTC"));
                const models = document.createElement("ul");
                for (const model of key.models) {
                    const entry = document.createElement("li");
                    entry.append(text("code", model));
                    models.append(entry);
                }
                card.append(models);
                if (!key.models_verified) card.append(text("p", "Список моделей у провайдера пока не удалось сверить."));
                cards.append(card);
            }
            const active = data.active;
            if (!cards.children.length) cards.append(text("p", "Бот ещё не выдавал вам ключи."));
            if (!active && data.recommenders.length) {
                actions.append(button("＋ Новая заявка", () => initModelForm(provider, {
                    mount, choices: data.recommenders, preferred: data.preferred, submit, reload,
                })));
                return;
            }
            if (!active) return;
            if (active.status === "pending") {
                actions.append(text("p", "Заявка на " + active.model + " у рекомендателя."));
                return;
            }
            if (active.status !== "approved") return;
            const key = button("Получить или показать ключ", () => keyAction(key));
            actions.append(key);
            if (active.pending_models.length) {
                actions.append(text("p", "На согласовании — " + active.pending_models.join(", ")));
            } else if (data.recommenders.length) {
                actions.append(button("＋ Добавить модели", () => extensionForm(data)));
            }
            const current = data.keys.find((key) => key.status === "active");
            const ready = active.approved_models.filter((model) => !current?.models.includes(model));
            if (ready.length && current && provider === "deepinfra") {
                actions.append(text("p", "При следующей выдаче — " + ready.join(", ")));
            }
        }
        await reload();
    }

    function initModelForm(provider, portal) {
        const isOpenRouter = provider === "openrouter";
        const title = isOpenRouter ? "OpenRouter" : "DeepInfra";
        const template = document.getElementById("deepinfra-template");
        const form = template.content.firstElementChild.cloneNode(true);
        if (portal) {
            portal.mount.replaceChildren(form);
        } else {
            document.getElementById("server-form").replaceWith(form);
            document.getElementById("form-title").textContent = "Доступ к " + title;
        }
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
        const requestNonce = portal && !isOpenRouter ? globalThis.crypto?.randomUUID?.() : null;
        let touched = false;

        telegram?.ready();
        telegram?.expand();
        accessTerm.min = today;

        if (!portal && urlParameters.get("recommender_version") !== "2") {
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
            choices = portal?.choices || JSON.parse(urlParameters.get("rec") || "[]");
        } catch {
            choices = [];
        }
        choices = Array.isArray(choices) ? choices.filter((choice) =>
            Number.isSafeInteger(choice?.id) && choice.id > 0 && typeof choice.label === "string"
        ) : [];
        const preferred = portal ? String(portal.preferred[0] || "") : urlParameters.get("preferred");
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

        form.addEventListener("submit", async (event) => {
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
            if (!portal && !telegram?.sendData) {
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
            if (portal) {
                try {
                    const { message } = await portal.submit({
                        action: "new", form: JSON.parse(data),
                        ...(requestNonce ? { request_nonce: requestNonce } : {}),
                    });
                    form.hidden = true;
                    await portal.reload(message);
                } catch (error) {
                    showError(error.message);
                    submitButton.disabled = false;
                    submitButton.querySelector("span").textContent = "Отправить заявку";
                }
            } else {
                telegram.sendData(data);
            }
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
