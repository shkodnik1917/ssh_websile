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
    if (provider === "subscription" || provider === "subscription_edit") {
        initSubscriptionForm(provider === "subscription_edit");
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
    const serverRecommenders = readChoices("rec");
    const selfId = telegram?.initDataUnsafe?.user?.id;
    const serverPicker = urlParameters.has("rec") ? window.brainlabRecommenderPicker(
        document.getElementById("server-recommender-picker"), serverRecommenders.filter((choice) => choice.id !== selfId),
        { preferred: readChoices("preferred") },
    ) : null;
    document.getElementById("server-recommenders").hidden = !serverPicker;

    function readChoices(key) {
        try {
            const data = JSON.parse(urlParameters.get(key) || "[]");
            return Array.isArray(data) ? data : [];
        } catch {
            return [];
        }
    }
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
            ...(serverPicker ? { recommender_ids: serverPicker.get().ids } : {}),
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

    function moneyCents(value) {
        const normalized = value.trim().replace(",", ".");
        if (!/^\d+(?:\.\d{1,2})?$/.test(normalized)) return 0;
        const [whole, fraction = ""] = normalized.split(".");
        return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
    }

    function budgetShareFields(sharesHost, sharesTotal, totalCents) {
        let ids = [];
        function readShares() {
            if (ids.length === 1) return [{ lead_id: ids[0], percent: 100 }];
            return [...sharesHost.children].map((row) => ({
                lead_id: Number(row.dataset.lead), percent: Number(row.querySelector("input").value),
            }));
        }

        function updateShares() {
            const last = sharesHost.lastElementChild?.querySelector("input");
            if (last) {
                const entered = [...sharesHost.children].slice(0, -1).map((row) => row.querySelector("input"));
                const remaining = 100 - entered.reduce((sum, input) => sum + Number(input.value), 0);
                const valid = entered.every((input) => input.validity.valid)
                    && Number.isInteger(remaining) && remaining >= 1 && remaining <= 100;
                last.value = valid ? String(remaining) : "";
            }
            const shares = readShares();
            const sum = shares.reduce((total, share) => total + share.percent, 0);
            const total = totalCents();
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
                row.querySelector("output").textContent = total > 0 && shares[index]?.percent
                    ? formatDollars(ranked[index].cents)
                    : "";
            });
            sharesTotal.textContent = last && !last.value
                ? "Укажите доли и оставьте последнему рекомендателю хотя бы 1%."
                : `Распределено ${sum}% из 100%`;
        }

        function renderShares({ ids: selected, labels }, existing = null) {
            ids = selected;
            sharesHost.hidden = sharesTotal.hidden = ids.length < 2;
            sharesHost.replaceChildren();
            if (ids.length < 2) return;
            const share = Math.floor(100 / ids.length);
            for (const [index, id] of ids.entries()) {
                const row = document.createElement("div");
                row.className = "budget-share";
                row.dataset.lead = String(id);
                const name = document.createElement("span");
                name.textContent = labels[index];
                const part = document.createElement("label");
                part.className = "field";
                const partTitle = document.createElement("span");
                partTitle.textContent = index === ids.length - 1 ? "Остаток, %" : "Доля, %";
                const input = document.createElement("input");
                input.type = "number";
                input.inputMode = "numeric";
                input.min = "1";
                input.max = "100";
                input.step = "1";
                input.readOnly = index === ids.length - 1;
                input.required = !input.readOnly;
                input.value = String(existing?.get(id) ?? (share + (index < 100 % ids.length ? 1 : 0)));
                part.append(partTitle, input);
                const output = document.createElement("output");
                output.className = "section-hint";
                row.append(name, part, output);
                sharesHost.append(row);
            }
            updateShares();
        }

        return { render: renderShares, read: readShares, update: updateShares };
    }

    function bindReceiptDate(input) {
        if (input.type === "date") return;
        input.addEventListener("input", (event) => {
            if (event.isComposing) return;
            const value = input.value;
            const iso = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/.exec(value);
            const digits = iso ? iso[3] + iso[2] + iso[1] : value.replace(/[^0-9]/g, "").slice(0, 8);
            const display = [digits.slice(0, 2), digits.slice(2, 4), digits.slice(4)].filter(Boolean).join(" ");
            if (display === value) return;
            const beforeCursor = value.slice(0, input.selectionStart).replace(/[^0-9]/g, "").length;
            const cursor = iso ? display.length : beforeCursor + Number(beforeCursor > 2) + Number(beforeCursor > 4);
            input.value = display;
            input.setSelectionRange(cursor, cursor);
        });
    }

    function receiptDateValue(input) {
        if (input.type === "date") return input.value;
        const parts = /^([0-9]{2})[. ]?([0-9]{2})[. ]?([0-9]{4})$/.exec(input.value.trim());
        if (!parts) return "";
        const [, day, month, year] = parts;
        const iso = year + "-" + month + "-" + day;
        const date = new Date(iso + "T00:00:00Z");
        if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== iso) return "";
        input.value = [day, month, year].join(" ");
        return iso;
    }

    async function initSubscriptionForm(editing) {
        const template = document.getElementById("subscription-template");
        const form = template.content.firstElementChild.cloneNode(true);
        document.getElementById("server-form").replaceWith(form);
        document.getElementById("form-title").textContent = editing ? "Редактировать чек" : "Другие провайдеры";
        document.title = "BRAIn Lab — чеки";
        const fields = form.elements;
        const errorBox = form.querySelector("#subscription-error");
        const submit = form.querySelector("button[type=submit]");
        const requestId = urlParameters.get("request_id") || "";
        const path = editing ? "/receipt-edits/" + requestId : "/subscriptions";
        let existing = null;
        telegram?.ready();
        telegram?.expand();
        if (editing) {
            submit.disabled = true;
            submit.querySelector("span").textContent = "Загружаю чек…";
            try {
                if (!/^[A-Za-z0-9_-]{1,48}$/.test(requestId)) throw new Error("Откройте редактирование из «Моих чеков».");
                existing = await receiptRequest(path);
            } catch (error) {
                showError(error.message);
                submit.querySelector("span").textContent = "Откройте форму заново";
                return;
            }
            if (existing.mode === "note") {
                const note = fields.namedItem("purpose");
                const heading = form.querySelector("#subscription-title");
                const content = heading.parentElement;
                const slot = form.querySelector("#subscription-receipts");
                const summary = document.createElement("p");
                summary.className = "section-hint";
                summary.textContent = [existing.amount_label, existing.date_label].filter(Boolean).join(" · ");
                heading.textContent = existing.title;
                note.value = existing.purpose;
                slot.hidden = false;
                content.replaceChildren(heading, summary, slot, note.closest("label"));
                [...form.querySelectorAll(".form-section")].slice(1).forEach((section) => section.remove());
                const editable = Boolean(existing.allow_attachment_changes);
                const attachments = initReceiptFiles(slot, showError, {
                    requestId, saved: existing.attachments || [], editable,
                });
                document.getElementById("form-title").textContent = editable ? "Редактировать чек" : "Заметка к чеку";
                submit.querySelector("span").textContent = editable ? "Сохранить изменения" : "Сохранить заметку";
                submit.disabled = false;
                form.addEventListener("submit", async (event) => {
                    event.preventDefault();
                    if (submit.disabled || !form.reportValidity()) return;
                    if (editable && !attachments.length) {
                        showError("Прикрепите хотя бы один чек.");
                        return;
                    }
                    const payload = { purpose: note.value.trim() };
                    if (editable) {
                        payload.keep_files = attachments.keep;
                        payload.attachment_revision = existing.attachment_revision;
                    }
                    await sendReceiptForm(form, submit, showError, path, JSON.stringify(payload), attachments.uploads);
                });
                return;
            }
        }
        const productSelect = fields.namedItem("product");
        const otherProvider = fields.namedItem("other_provider");
        const tariff = fields.namedItem("tariff");
        const version = editing ? "5" : urlParameters.get("subscription_version");
        const budgetEnabled = version === "5";
        const uploadEnabled = version === "3" || version === "4" || budgetEnabled;
        const expanded = version === "2" || uploadEnabled;
        if (expanded) {
            for (const [value, label] of [
                ["claude", "Claude"], ["grok", "Grok"], ["kimi", "Kimi"],
                ["deepseek", "DeepSeek"], ["other", "Другой провайдер"],
            ]) {
                productSelect.add(new Option(label, value));
            }
        }
        const lead = fields.namedItem("lead_id");
        const paymentDate = fields.namedItem("paid_on");
        bindReceiptDate(paymentDate);
        const leadRow = lead.closest("label");
        const term = fields.namedItem("term_months");
        const card = form.querySelector("#subscription-account");
        const leadKey = "brainlab_subscription_recommender_v1";
        const budget = form.querySelector("#subscription-budget");
        const sharesHost = form.querySelector("#subscription-shares");
        const sharesTotal = form.querySelector("#subscription-share-total");
        const budgetPickerHost = form.querySelector("#subscription-budget-picker");
        const usdField = fields.namedItem("budget_usd");
        const usdRow = usdField.closest("label");
        const currencyField = fields.namedItem("currency");
        const amountField = fields.namedItem("amount");
        const allocation = budgetShareFields(
            sharesHost, sharesTotal, () => moneyCents(currencyField.value === "USD" ? amountField.value : usdField.value),
        );
        const applicantsId = editing ? Number(telegram?.initDataUnsafe?.user?.id) : Number(urlParameters.get("actor"));
        let leadTouched = false;
        let roster = [];
        const receiptSlot = form.querySelector("#subscription-receipts");
        const saved = existing?.attachments ?? (existing?.files || []).map((name) => ({ name }));
        const attachments = uploadEnabled ? initReceiptFiles(receiptSlot, showError, { requestId, saved }) : null;
        if (uploadEnabled) {
            form.querySelector("#self-receipt-note").textContent = "Добавьте чеки в этой форме";
        }

        try {
            const options = existing?.recommenders ?? JSON.parse(urlParameters.get("recommenders") || "[]");
            roster = options.filter((option) => Number.isSafeInteger(option?.id) && option.id > 0 && typeof option.label === "string");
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
            document.getElementById("form-title").textContent = editing ? "Редактировать чек" : "Учесть оплаченный чек";
            submit.querySelector("span").textContent = editing ? "Сохранить изменения" : "Сохранить чек";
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

        if (existing) {
            productSelect.value = existing.product;
            otherProvider.value = existing.other_provider;
            tariff.value = existing.tariff;
            amountField.value = existing.amount;
            currencyField.value = existing.currency;
            term.value = String(existing.term_months);
            paymentDate.value = existing.paid_on.split("-").reverse().join(" ");
            usdField.value = existing.budget_usd;
            fields.namedItem("purpose").value = existing.purpose;
        }

        if (budgetEnabled) {
            const rosterCount = form.querySelector("#subscription-budget-count");
            if (rosterCount) rosterCount.textContent = "Лиды BRAIn Lab · " + roster.length + " в списке";
            for (const item of roster) {
                if (item.id === applicantsId) item.label += " (я)";
            }
            let savedShares = existing ? new Map(existing.budget_shares.map((share) => [share.lead_id, share.percent])) : null;
            const preferred = (savedShares ? [...savedShares.keys()] : readChoices("preferred"))
                .filter((id) => roster.some((option) => option.id === id));
            if (!editing && !preferred.length && roster.some((option) => option.id === applicantsId)) preferred.push(applicantsId);
            window.brainlabRecommenderPicker(budgetPickerHost, roster, {
                preferred, maximum: 6, onChange: (selection) => {
                    allocation.render(selection, savedShares);
                    savedShares = null;
                },
            });
            allocation.update();
            form.addEventListener("input", allocation.update);
        }

        function updateFields() {
            const product = productSelect.value;
            const mode = fields.namedItem("mode").value;
            const yearly = term.querySelector('[value="12"]');
            term.closest("label").hidden = product === "deepseek";
            term.disabled = product === "deepseek";
            yearly.disabled = !product || product === "chatgpt" || term.disabled;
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
            leadRow.hidden = lead.disabled = budgetEnabled;
            lead.required = !budgetEnabled;
            if (budgetEnabled) form.querySelector("#subscription-approval").textContent = "Из чьих бюджетов учесть чек";
            budget.hidden = !budgetEnabled;
            usdRow.hidden = !budgetEnabled || !currencyField.value || currencyField.value === "USD";
            usdField.disabled = usdRow.hidden;
            usdField.required = !usdRow.hidden;
            if (budgetEnabled) allocation.update();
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
        submit.disabled = false;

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
            if (payload.mode === "self") {
                payload.paid_on = receiptDateValue(paymentDate);
                if (!payload.paid_on) {
                    showError("Введите дату оплаты в порядке день, месяц, год.");
                    return;
                }
            }
            if (payload.mode === "help" && !payload.account_email && !payload.account_nick) {
                showError("Укажите почту или ник аккаунта.");
                return;
            }
            if (budgetEnabled) allocation.update();
            const budgetShares = budgetEnabled ? allocation.read() : [];
            if (budgetEnabled && (budgetShares.some((share) => share.percent < 1)
                || budgetShares.reduce((sum, share) => sum + share.percent, 0) !== 100
                || new Set(budgetShares.map((share) => share.lead_id)).size !== budgetShares.length)) {
                showError("Выберите рекомендателей. Для нескольких человек сумма долей должна быть 100%.");
                return;
            }
            const data = JSON.stringify({
                ...payload,
                version: 1, kind: "subscription_request", lead_id: lead.disabled ? 0 : Number(lead.value),
                term_months: Number(term.value),
                ...(budgetEnabled ? { budget_shares: budgetShares } : {}),
                ...(existing?.attachment_revision ? {
                    keep_files: attachments.keep, attachment_revision: existing.attachment_revision,
                } : {}),
            });
            if (uploadEnabled) {
                if (payload.mode === "self" && !attachments.length) {
                    showError("Приложите хотя бы один чек.");
                    return;
                }
                if (!lead.disabled) cloudStorage?.setItem(leadKey, lead.value);
                await sendReceiptForm(form, submit, showError, path, data,
                    payload.mode === "self" ? attachments.uploads : []);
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

    function initReceiptFiles(slot, showError, { requestId = "", saved = [], editable = true } = {}) {
        const control = document.getElementById("receipt-files-template").content.cloneNode(true);
        slot.replaceChildren(control);
        const input = slot.querySelector('input[type="file"]');
        const paste = slot.querySelector(".receipt-paste");
        const list = slot.querySelector("ul");
        const files = saved.map((file, index) => ({ ...file, index }));
        const imageType = /^image\/(jpeg|png|webp|heic|heif)$/i;
        const formatSize = (size) => new Intl.NumberFormat("ru", { maximumFractionDigits: 1 })
            .format(size / 1024 / 1024) + " МБ";

        if (!editable) {
            input.closest("label").hidden = true;
            slot.querySelector(".receipt-upload-hint").hidden = true;
        }

        function blobFor(file) {
            if (file.upload) return Promise.resolve(file.upload);
            if (!file.blob) {
                file.blob = receiptRequest("/receipts/" + requestId + "/" + file.index, undefined, "blob")
                    .catch((error) => { file.blob = null; throw error; });
            }
            return file.blob;
        }

        function assetButton(label, file) {
            const button = document.createElement("button");
            button.type = "button";
            button.textContent = label;
            button.setAttribute("aria-label", label + " " + file.name);
            return button;
        }

        function redraw() {
            list.replaceChildren(...files.map((file, index) => {
                const row = document.createElement("li");
                const meta = document.createElement("div");
                meta.className = "receipt-file-meta";
                const name = document.createElement("span");
                name.textContent = file.name + (file.upload ? " · " + formatSize(file.upload.size) : "");
                meta.append(name);
                if (imageType.test(file.mime || "")) {
                    const image = document.createElement("img");
                    image.className = "receipt-file-preview";
                    image.alt = "Фото чека " + (index + 1);
                    image.hidden = true;
                    image.addEventListener("load", () => { image.hidden = false; });
                    meta.prepend(image);
                    blobFor(file).then((blob) => {
                        if (!row.isConnected) return;
                        file.preview ||= URL.createObjectURL(blob);
                        image.src = file.preview;
                    }).catch(() => {});
                }
                const actions = document.createElement("div");
                actions.className = "receipt-file-actions";
                const save = assetButton("Скачать", file);
                save.addEventListener("click", async () => {
                    save.disabled = true;
                    try {
                        const blob = await blobFor(file);
                        const url = URL.createObjectURL(blob);
                        const link = document.createElement("a");
                        link.href = url;
                        link.download = file.name;
                        document.body.append(link);
                        link.click();
                        link.remove();
                        setTimeout(() => URL.revokeObjectURL(url), 2000);
                    } catch (error) {
                        showError(error.message);
                    } finally {
                        save.disabled = false;
                    }
                });
                actions.append(save);
                if (editable) {
                    const remove = assetButton("Удалить", file);
                    remove.addEventListener("click", () => {
                        if (file.preview) URL.revokeObjectURL(file.preview);
                        files.splice(index, 1);
                        showError("");
                        redraw();
                    });
                    actions.append(remove);
                }
                row.append(meta, actions);
                return row;
            }));
        }

        function addFiles(picked) {
            if (!picked.length) return;
            if (picked.some((file) => !file.size || !/\.(pdf|jpg|jpeg|png|webp|heic|heif)$/i.test(file.name)
                    && file.type !== "application/pdf" && !imageType.test(file.type))) {
                showError("Подойдут PDF, JPEG, PNG, WebP и HEIC.");
                return;
            }
            const combined = [...files];
            for (const upload of picked) {
                if (!combined.some(({ upload: previous }) => previous && previous.name === upload.name
                        && previous.size === upload.size && previous.lastModified === upload.lastModified)) {
                    combined.push({ name: upload.name, mime: upload.type, upload });
                }
            }
            if (combined.length > 6 || combined.reduce((total, file) => total + (file.upload?.size || 0), 0) > receiptLimit) {
                showError("Можно приложить до 6 файлов размером до 10 МБ суммарно.");
                return;
            }
            files.splice(0, files.length, ...combined);
            showError("");
            redraw();
        }

        if (editable) {
            input.addEventListener("change", () => {
                addFiles([...input.files]);
                input.value = "";
            });
            document.addEventListener("paste", (event) => {
                if (!slot.isConnected || slot.closest("[hidden]") || input.disabled) return;
                const clipboard = event.clipboardData;
                let images = [...(clipboard?.files ?? [])].filter((file) => imageType.test(file.type));
                if (!images.length) {
                    images = [...(clipboard?.items ?? [])].filter((item) => item.kind === "file" && imageType.test(item.type))
                        .map((item) => item.getAsFile()).filter(Boolean);
                }
                if (!images.length) return;
                event.preventDefault();
                addFiles(images);
            });
            if (paste && typeof navigator.clipboard?.read === "function") {
                paste.hidden = false;
                paste.addEventListener("click", async () => {
                    try {
                        const images = [];
                        for (const item of await navigator.clipboard.read()) {
                            const mime = item.types.find((type) => imageType.test(type));
                            if (!mime) continue;
                            const blob = await item.getType(mime);
                            images.push(new File([blob], "Чек из буфера." + mime.split("/")[1], { type: mime }));
                        }
                        if (!images.length) {
                            showError("В буфере обмена нет фото.");
                            return;
                        }
                        if (slot.isConnected && !input.disabled) addFiles(images);
                    } catch {
                        showError("Попробуйте вставить фото через Ctrl+V или ⌘V.");
                    }
                });
            }
        }
        redraw();
        return {
            get length() { return files.length; },
            get keep() { return files.filter((file) => file.index !== undefined).map((file) => file.index); },
            get uploads() { return files.flatMap((file) => file.upload ? [file.upload] : []); },
        };
    }

    async function receiptRequest(path, body, format = "json") {
        if (!telegram?.initData) throw new Error("Откройте форму из личного чата с ботом.");
        const controller = new AbortController();
        const timeoutMs = body instanceof FormData ? 100000 : body ? 65000 : 15000;
        const timeout = window.setTimeout(() => controller.abort(), timeoutMs);
        try {
            const response = await fetch(receiptApi + path, {
                method: body ? "POST" : "GET",
                body,
                credentials: "omit",
                cache: "no-store",
                headers: { "X-Telegram-Init-Data": telegram.initData },
                signal: controller.signal,
            });
            if (!response.ok) {
                const details = await response.json().catch((error) => {
                    if (controller.signal.aborted) throw error;
                    return null;
                });
                const fallback = response.status === 413
                    ? "Общий размер чеков не должен превышать 10 МБ."
                    : "Сервис сейчас недоступен. Попробуйте ещё раз.";
                throw new Error(details?.error || fallback);
            }
            return format === "blob" ? await response.blob() : await response.json();
        } catch (error) {
            if (controller.signal.aborted) {
                throw new Error(body
                    ? "Ответ не пришёл. Проверьте статус в чате с ботом перед повторной отправкой."
                    : "Сервис слишком долго отвечает. Попробуйте загрузить ещё раз.");
            }
            if (error instanceof TypeError || error instanceof SyntaxError) {
                throw new Error("Сервис сейчас недоступен. Попробуйте ещё раз.");
            }
            throw error;
        } finally {
            window.clearTimeout(timeout);
        }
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
            const { message } = await receiptRequest(path, body);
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
            const summary = await receiptRequest(path);
            panel.querySelector(".receipt-product").textContent = summary.product;
            if (isPayment) {
                const submit = panel.querySelector("button[type=submit]");
                const files = initReceiptFiles(panel.querySelector(".receipt-slot"), showError);
                const paymentDate = panel.elements.namedItem("paid_on");
                bindReceiptDate(paymentDate);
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
                    const paidOn = receiptDateValue(paymentDate);
                    if (!paidOn) {
                        showError("Введите дату оплаты в порядке день, месяц, год.");
                        return;
                    }
                    const payload = JSON.stringify({
                        amount: panel.elements.namedItem("amount").value.trim(),
                        paid_on: paidOn,
                    });
                    await sendReceiptForm(panel, submit, showError, path, payload, files.uploads);
                });
            } else {
                const info = panel.querySelector(".receipt-summary");
                for (const value of [
                    [summary.amount, summary.date].filter(Boolean).join(" · "),
                    summary.status, summary.purpose,
                ].filter(Boolean)) {
                    const line = document.createElement("p");
                    line.textContent = value;
                    info.append(line);
                }
                initReceiptFiles(panel.querySelector(".receipt-slot"), showError, {
                    requestId: id, saved: summary.files, editable: false,
                });
            }
        } catch (error) {
            showError(error.message);
            const retry = document.createElement("button");
            retry.type = "button";
            retry.className = "model-key-button";
            retry.textContent = "Повторить загрузку";
            retry.addEventListener("click", () => window.location.reload());
            panel.append(retry);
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
        const usd = formatDollars;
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
            return receiptRequest(path, JSON.stringify(data));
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
            const picker = window.brainlabRecommenderPicker(
                form.querySelector(".model-extension-recommenders"), data.recommenders, { preferred: data.preferred },
            );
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
                    const recommender_ids = picker.get().ids;
                    if (!recommender_ids.length) throw new Error("Выберите хотя бы одного рекомендателя.");
                    const { message } = await submit({ action: "extend", models, recommender_ids });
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
            if (view && message) return;
            try {
                const data = await receiptRequest(path);
                result.textContent = message;
                render(data);
            } catch (error) {
                result.textContent = message ? message + " " + error.message : error.message;
                actions.replaceChildren(button("Повторить загрузку", () => reload(message)));
            }
        }
        function render(data) {
            cards.replaceChildren();
            actions.replaceChildren();
            mount.replaceChildren();
            if (view === "new") {
                if (data.new_allowed === false) {
                    result.textContent = "У вас уже есть действующая заявка. Откройте ключ в боте.";
                    return;
                }
                if (!data.recommenders.length) {
                    result.textContent = "Список рекомендателей сейчас недоступен.";
                    return;
                }
                initModelForm(provider, {
                    mount, choices: data.recommenders, preferred: data.preferred,
                    selfBudget: data.self_budget, funded: data.funded, submit, reload,
                });
                return;
            }
            if (view === "extend") {
                if (provider === "deepinfra") {
                    result.textContent = "Для другой модели DeepInfra откройте «Новый ключ» в боте.";
                    return;
                }
                const active = data.active;
                if (!requestedKey || !active || active.request_id !== requestedKey || active.status !== "approved") {
                    result.textContent = "Откройте нужный ключ из личного чата с ботом.";
                    return;
                }
                const context = document.createElement("article");
                context.className = "model-key-card";
                const models = data.keys.find((key) => key.status === "active")?.models || [active.model];
                context.append(text("h3", active.project), text("p", usd(active.limit_cents) + " в месяц"));
                context.append(text("p", active.all_models ? "Все доступные модели" : models.join(", ")));
                cards.append(context);
                if (active.all_models) return;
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
                if (key.all_models) {
                    card.append(text("p", "Все доступные модели"));
                } else {
                    const models = document.createElement("ul");
                    for (const model of key.models) {
                        const entry = document.createElement("li");
                        entry.append(text("code", model));
                        models.append(entry);
                    }
                    card.append(models);
                }
                if (!key.models_verified) card.append(text("p", "Список моделей у провайдера пока не удалось сверить."));
                cards.append(card);
            }
            const active = data.active;
            if (!cards.children.length) cards.append(text("p", "Бот ещё не выдавал вам ключи."));
            if (!active && data.recommenders.length) {
                actions.append(button("＋ Новая заявка", () => initModelForm(provider, {
                    mount, choices: data.recommenders, preferred: data.preferred,
                    selfBudget: data.self_budget, funded: data.funded, submit, reload,
                })));
                return;
            }
            if (!active) return;
            if (active.status === "pending") {
                actions.append(text("p", active.all_models ? "Заявка на все модели у рекомендателя."
                    : "Заявка на " + active.model + " у рекомендателя."));
                return;
            }
            if (active.status !== "approved") return;
            const key = button("Получить или показать ключ", () => keyAction(key));
            actions.append(key);
            if (active.all_models) return;
            if (active.pending_models.length) {
                actions.append(text("p", "На согласовании — " + active.pending_models.join(", ")));
            } else if (provider === "openrouter" && data.recommenders.length) {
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

    function formatDollars(cents) {
        return "$" + (cents / 100).toFixed(2);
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

        const fields = ["project", "activity", "access_term", "monthly_limit"];
        const model = form.elements.namedItem("model");
        if (isOpenRouter) {
            form.querySelector("#deepinfra-model-row").remove();
        } else {
            form.querySelector("#model-all-hint").remove();
            model.required = true;
            fields.push("model");
        }
        const activity = form.elements.namedItem("activity");
        const activityCount = form.querySelector("#deepinfra-activity-count");
        const accessTerm = form.elements.namedItem("access_term");
        const monthlyLimit = form.elements.namedItem("monthly_limit");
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

        let choices;
        try {
            choices = portal?.choices || JSON.parse(urlParameters.get("rec") || "[]");
        } catch {
            choices = [];
        }
        choices = Array.isArray(choices) ? choices.filter((choice) =>
            Number.isSafeInteger(choice?.id) && choice.id > 0 && typeof choice.label === "string"
        ) : [];
        const preferred = portal?.preferred || [].concat(urlParameters.get("preferred") || []);
        const funded = portal?.funded || urlParameters.get("funding") === "1";
        const selfBudget = funded ? Number(portal?.selfBudget ?? urlParameters.get("self_budget")) : 0;
        const allocation = funded ? budgetShareFields(
            form.querySelector("#model-budget-shares"), form.querySelector("#model-budget-total"),
            () => moneyCents(monthlyLimit.value),
        ) : null;
        if (funded) {
            form.querySelector("#deepinfra-recommender-title").textContent = "Рекомендатели и бюджеты";
            form.querySelector("#deepinfra-recommender-title + p").textContent =
                "Выберите лидов, из чьих бюджетов учесть расход. Каждый согласует свою долю.";
            form.addEventListener("input", allocation.update);
        }
        const picker = window.brainlabRecommenderPicker(recommenders, choices, {
            preferred, maximum: funded ? 6 : 16, onChange: allocation?.render,
        });

        function showError(text) {
            formError.textContent = text;
            formError.hidden = !text;
        }

        if (!picker.size) {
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
            if (!selfBudget || draft?.self_budget === selfBudget) {
                const saved = Array.isArray(draft?.recommender_ids) ? draft.recommender_ids : [draft?.recommender_id];
                picker.set(saved);
            }
            if (!picker.get().ids.length) preferProfileRecommender();
            activityCount.textContent = String(activity.value.length);
        });

        function preferProfileRecommender() {
            loadProfileRecommenders((ids) => {
                if (touched) return;
                if (!picker.get().ids.length) picker.set(ids);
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
                    cloudStorage.setItem(draftKey, JSON.stringify({
                        ...fieldValues(), recommender_ids: picker.get().ids, self_budget: selfBudget,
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
            if (!isOpenRouter) {
                model.setCustomValidity(/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(payload.model)
                    ? "" : "Укажите ID модели в формате provider/model.");
            }
            monthlyLimit.setCustomValidity(/^[0-9]{1,9}(?:[.,][0-9]{1,2})?$/.test(payload.monthly_limit)
                && Number(payload.monthly_limit.replace(",", ".")) > 0
                ? "" : "Укажите сумму больше нуля с точностью до центов.");
            if (!payload.project || !form.reportValidity()) {
                showError("Проверьте обязательные поля заявки.");
                return;
            }
            const recommenderIds = picker.get().ids;
            if (!recommenderIds.length) {
                showError("Выберите хотя бы одного рекомендателя.");
                return;
            }
            allocation?.update();
            const shares = allocation?.read();
            if (shares && (shares.some((share) => share.percent < 1)
                || shares.reduce((total, share) => total + share.percent, 0) !== 100)) {
                showError("Распределите 100% между выбранными лидами.");
                return;
            }
            const data = JSON.stringify({
                version: 1,
                kind: provider + "_request",
                ...payload,
                recommender_ids: recommenderIds,
                ...(shares ? { budget_shares: shares } : {}),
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
                recommender_ids: recommenderIds,
                self_budget: selfBudget,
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

})();
