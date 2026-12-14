(() => {
    "use strict";

    window.brainlabRecommenderPicker = function (host, choices, { preferred = [], maximum = 16, onChange } = {}) {
        const people = new Map(choices.filter((choice) =>
            Number.isSafeInteger(choice?.id) && choice.id > 0 && typeof choice.label === "string" && !choice.is_applicant
        ).map((choice) => [choice.id, choice.label]));
        const selected = new Set();
        const dropdown = document.createElement("details");
        dropdown.className = "recommender-picker";
        const summary = document.createElement("summary");
        const list = document.createElement("div");
        list.className = "recommender-options";
        list.setAttribute("role", "group");
        list.setAttribute("aria-label", "Рекомендатели");
        const inputs = new Map();

        function get() {
            const ids = [...selected];
            return { ids, labels: ids.map((id) => people.get(id)) };
        }

        function refresh() {
            const current = get();
            summary.textContent = current.labels.length ? current.labels.join(", ") : "Выберите рекомендателей";
            for (const [id, input] of inputs) {
                input.checked = selected.has(id);
                input.disabled = selected.size >= maximum && !input.checked;
            }
            onChange?.(current);
        }

        function set(ids) {
            selected.clear();
            for (const id of ids.map(Number)) {
                if (people.has(id) && selected.size < maximum) selected.add(id);
            }
            refresh();
        }

        for (const [id, name] of people) {
            const label = document.createElement("label");
            const input = document.createElement("input");
            input.type = "checkbox";
            input.value = String(id);
            const text = document.createElement("span");
            text.textContent = name;
            input.addEventListener("change", () => {
                if (input.checked) selected.add(id);
                else selected.delete(id);
                refresh();
            });
            inputs.set(id, input);
            label.append(input, text);
            list.append(label);
        }
        if (!people.size) {
            const empty = document.createElement("p");
            empty.textContent = "Список рекомендателей сейчас недоступен.";
            list.append(empty);
        }
        dropdown.addEventListener("keydown", (event) => {
            if (event.key === "Escape" && dropdown.open) {
                event.preventDefault();
                dropdown.open = false;
                summary.focus();
            }
        });
        dropdown.append(summary, list);
        host.replaceChildren(dropdown);
        set(preferred);
        return { get, set, size: people.size };
    };

    if (!document.getElementById("access-form")) return;
    const telegram = window.Telegram?.WebApp;
    const cloudStorage = telegram?.isVersionAtLeast?.("6.9")
        ? telegram.CloudStorage
        : null;
    const form = document.getElementById("access-form");
    const submitButton = document.getElementById("submit-button");
    const submitLabel = submitButton.querySelector("span");
    const formError = document.getElementById("form-error");
    const fullName = document.getElementById("full-name");
    const recommenderGrid = document.getElementById("recommender-grid");
    const recommenderEmpty = document.getElementById("recommender-empty");
    const storageKey = "brainlab_server_access_profile_v1";
    let submitted = false;
    let touched = false;
    let saveTimer;

    telegram?.ready();
    telegram?.expand();

    const candidates = parseCandidates();
    const picker = window.brainlabRecommenderPicker(recommenderGrid, candidates);
    recommenderEmpty.hidden = picker.size > 0;

    function parseCandidates() {
        const raw = new URLSearchParams(window.location.search).get("rec");
        let parsed = null;
        try {
            parsed = JSON.parse(raw || "[]");
        } catch {
            return [];
        }
        if (!Array.isArray(parsed)) {
            return [];
        }
        return parsed.filter(
            (item) =>
                item
                && Number.isInteger(item.id)
                && item.id > 0
                && typeof item.label === "string",
        );
    }

    const selectedRecommenders = picker.get;
    const applySelectedIds = picker.set;

    function loadDraft() {
        const finish = (rawDraft) => {
            let draft = null;
            try {
                draft = JSON.parse(rawDraft || "null");
            } catch {
                // Ignore a malformed cloud draft and use Telegram profile data.
            }
            if (touched) {
                return;
            }
            if (draft && typeof draft.full_name === "string") {
                fullName.value = draft.full_name;
            }
            if (draft && Array.isArray(draft.recommender_ids)) {
                applySelectedIds(draft.recommender_ids);
            }
            if (!fullName.value) {
                const user = telegram?.initDataUnsafe?.user;
                fullName.value = [user?.first_name, user?.last_name]
                    .filter(Boolean)
                    .join(" ");
            }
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
        const selection = selectedRecommenders();
        cloudStorage.setItem(
            storageKey,
            JSON.stringify({
                full_name: fullName.value,
                recommender: selection.labels.join(", "),
                recommender_ids: selection.ids,
            }),
        );
    }

    function queueDraftSave() {
        window.clearTimeout(saveTimer);
        saveTimer = window.setTimeout(saveDraft, 250);
    }

    loadDraft();

    function isHumanName(value) {
        const words = value.trim().split(/\s+/);
        return words.length >= 2
            && words.every((word) => /^(?=.*\p{L})[\p{L}-]+$/u.test(word));
    }

    function validateForm() {
        fullName.setCustomValidity(
            isHumanName(fullName.value) ? "" : "Укажите имя и фамилию.",
        );
        return form.reportValidity();
    }

    form.addEventListener("input", (event) => {
        touched = true;
        event.target.setCustomValidity?.("");
        formError.hidden = true;
        queueDraftSave();
    });

    form.addEventListener("change", () => {
        touched = true;
        queueDraftSave();
    });

    form.addEventListener("submit", (event) => {
        event.preventDefault();
        if (submitted || !validateForm()) {
            return;
        }
        const selection = selectedRecommenders();
        const data = JSON.stringify({
            version: 1,
            kind: "profile",
            full_name: fullName.value.trim(),
            recommender: selection.labels.join(", "),
            recommender_ids: selection.ids,
        });
        if (!telegram?.sendData) {
            formError.textContent = "Откройте эту форму кнопкой внутри Telegram-бота.";
            formError.hidden = false;
            return;
        }
        window.clearTimeout(saveTimer);
        saveDraft();
        submitted = true;
        submitButton.disabled = true;
        submitLabel.textContent = "Сохраняю…";
        telegram.sendData(data);
    });
})();
