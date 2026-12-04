(function () {
  const $ = (selector) => document.querySelector(selector);
  const gate = $("#auth-gate");
  const status = $("#auth-status");
  const emailInput = $("#auth-email");
  const passwordInput = $("#auth-password");
  const submitButton = $("#auth-submit");
  const googleButton = $("#auth-google");
  const setupNotice = $("#auth-setup");
  const config = window.CB_SUPABASE_CONFIG;
  const supportedItemTypes = new Set(["course", "skill", "exam", "path", "destination", "quiz_result", "other"]);
  let supabaseClient;
  let user = null;
  let authMode = "signin";
  let busy = false;
  let applyingRemoteItems = false;
  let dataReady = false;
  let currentUserId = null;
  let authRevision = 0;
  let accountLoadPromise = null;
  let knownSavedItems = new Map();
  let pendingLocalItems = [];
  let pendingLocalResult = null;
  let queuedSave = Promise.resolve();
  let quizSavePromise = Promise.resolve(null);
  const guestItemsKey = "cb_guest_list";
  const guestResultKey = "cb_guest_last_result";

  function initializeGuestBackup() {
    try {
      if (localStorage.getItem(guestItemsKey) === null) {
        localStorage.setItem(guestItemsKey, JSON.stringify(localItems()));
      }
      if (localStorage.getItem(guestResultKey) === null) {
        const result = localStorage.getItem("cb_last_result");
        if (result !== null) localStorage.setItem(guestResultKey, result);
      }
    } catch (error) {
      console.error("Could not preserve existing device-only data:", error);
    }
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (character) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    })[character]);
  }

  function showGate(message, isError) {
    gate.hidden = false;
    document.documentElement.classList.remove("cb-auth-pending", "cb-auth-ready");
    document.documentElement.classList.add("cb-auth-required");
    if (message) {
      status.textContent = message;
      status.setAttribute("role", isError ? "alert" : "status");
    }
    if (!gate.contains(document.activeElement)) emailInput.focus();
  }

  function showApp() {
    gate.hidden = true;
    status.textContent = "";
    document.documentElement.classList.remove("cb-auth-pending", "cb-auth-required");
    document.documentElement.classList.add("cb-auth-ready");
  }

  function errorMessage(error) {
    return error && error.message ? error.message : String(error || "Unknown error");
  }

  function setBusy(value) {
    busy = value;
    [submitButton, googleButton, $("#auth-mode"), $("#auth-magic")].forEach((button) => {
      button.disabled = value;
    });
  }

  function setAuthMode(mode) {
    authMode = mode;
    const signingUp = mode === "signup";
    $("#auth-title").textContent = signingUp ? "Create your account." : "Sign in to continue.";
    submitButton.textContent = signingUp ? "Create account with email" : "Sign in with email";
    $("#auth-mode").textContent = signingUp ? "I already have an account" : "Create an account";
    passwordInput.autocomplete = signingUp ? "new-password" : "current-password";
  }

  function normalizedItem(item, index) {
    if (!item || typeof item !== "object") return null;
    if (Array.isArray(item.topMatches)) {
      return {
        type: "quiz_result",
        id: String(item.timestamp || "saved-result-" + index),
        data: item,
      };
    }
    if (item.id == null || String(item.id).length === 0) return null;
    const type = supportedItemTypes.has(item.type) ? item.type : "other";
    return { type, id: String(item.id), data: item };
  }

  function itemKey(item) {
    return item.type + ":" + item.id;
  }

  function snapshotItems(items) {
    const result = new Map();
    items.forEach((item, index) => {
      const normalized = normalizedItem(item, index);
      if (normalized) result.set(itemKey(normalized), normalized);
    });
    return result;
  }

  function localItems() {
    return Array.isArray(window.CB.saved) ? window.CB.saved.slice() : [];
  }

  function localQuizResult() {
    try {
      const result = JSON.parse(localStorage.getItem("cb_last_result") || "null");
      return result && Array.isArray(result.topMatches) ? result : null;
    } catch (error) {
      console.error("Could not read the saved local quiz result:", error);
      return null;
    }
  }

  function replaceSavedItems(items) {
    applyingRemoteItems = true;
    window.CB.saved.splice(0, window.CB.saved.length, ...items);
    applyingRemoteItems = false;
    knownSavedItems = snapshotItems(items);
    document.dispatchEvent(new Event("cb:list"));
  }

  function safeQuizResult(result) {
    return {
      stream: String(result.stream || ""),
      topMatches: (Array.isArray(result.topMatches) ? result.topMatches : []).slice(0, 3).map((match) => ({
        key: String(match.key || ""),
        name: String(match.name || ""),
        pct: Number(match.pct) || 0,
      })),
      courses: (Array.isArray(result.courses) ? result.courses : []).slice(0, 5).map((course) => ({
        id: String(course.id || ""),
        name: String(course.name || ""),
        pct: Number(course.pct) || 0,
      })),
      skills: (Array.isArray(result.skills) ? result.skills : []).slice(0, 3).map((skill) => ({
        id: String(skill.id || ""),
        name: String(skill.name || ""),
        pct: Number(skill.pct) || 0,
      })),
      timestamp: String(result.timestamp || new Date().toISOString()),
    };
  }

  function renderHistory(results) {
    const container = $("#cloud-history-list");
    if (!results.length) {
      container.innerHTML = '<p class="ds-e">No saved quiz results yet. Take the career quiz to build your history.</p>';
      return;
    }
    container.innerHTML = results.map(historyItem).join("");
  }

  function renderAccount() {
    const email = user && user.email ? user.email : "Signed in";
    $("#account-info").textContent = "Signed in as " + email + ". Your saved data is synced to your account.";
    $("#account-menu-info").textContent = email;
    $("#settings-account-info").textContent = "Signed in as " + email + ".";
    $("#account-signout").hidden = false;
    $("#settings-signout").hidden = false;
  }

  function renderImportButton() {
    const button = $("#import-local");
    const itemCount = pendingLocalItems.length;
    const hasResult = !!pendingLocalResult;
    button.hidden = !itemCount && !hasResult;
    button.textContent = "Import " + itemCount + " saved item" + (itemCount === 1 ? "" : "s") +
      (hasResult ? " and latest quiz result" : "") + " from this device";
  }

  async function recordActivity(kind) {
    try {
      const { error } = await supabaseClient.functions.invoke("record-activity", {
        body: { kind },
      });
      if (error) {
        console.error("Could not record account activity:", error);
        window.toast("Your account is available, but activity metrics could not be updated.");
      }
    } catch (error) {
      console.error("Could not reach the activity endpoint:", error);
      window.toast("Your account is available, but activity metrics could not be updated.");
    }
  }

  async function saveSavedRows(items) {
    const rows = items.map((item) => ({
      user_id: user.id,
      item_type: item.type,
      item_id: item.id,
      item_data: item.data,
    }));
    if (!rows.length) return { error: null };
    return supabaseClient.from("saved_items").upsert(rows, {
      onConflict: "user_id,item_type,item_id",
    });
  }

  async function saveQuizResult(result, notify) {
    if (!user) return null;
    const { data, error } = await supabaseClient.from("quiz_results").insert({
      user_id: user.id,
      result_data: safeQuizResult(result),
    }).select("id,created_at,result_data").single();
    if (error) {
      console.error("Could not save quiz result:", error);
      if (notify) window.toast("Your result is available, but it could not be saved to your account.");
      return null;
    }
    if (notify) {
      window.toast("Quiz result saved to your account.");
      $("#cloud-history-list").insertAdjacentHTML("afterbegin", historyItem(data));
    }
    return data.id;
  }

  function historyItem(row) {
    const result = row.result_data;
    const matches = Array.isArray(result.topMatches) ? result.topMatches : [];
    const date = new Date(row.created_at).toLocaleDateString("en-IN", {
      day: "numeric",
      month: "short",
      year: "numeric",
    });
    const summary = matches.slice(0, 3).map((match) =>
      escapeHtml(String(match.name || "")) + " " + (Number(match.pct) || 0) + "%"
    ).join(", ");
    const stream = result.stream ? " · " + escapeHtml(String(result.stream)) : "";
    return '<article class="cloud-history-item"><b>' + date + stream + "</b><p>" + summary + "</p></article>";
  }

  async function submitFeedback(helpful) {
    const resultId = await quizSavePromise;
    if (!resultId || !user) {
      window.toast("Take a quiz while signed in before sending result feedback.");
      return;
    }
    const { error } = await supabaseClient.from("recommendation_feedback").upsert({
      user_id: user.id,
      quiz_result_id: resultId,
      helpful,
    }, { onConflict: "user_id,quiz_result_id" });
    if (error) {
      console.error("Could not save recommendation feedback:", error);
      window.toast("Your feedback could not be saved. Please try again.");
    }
  }

  async function loadAccountData() {
    const local = localItems();
    const localResult = localQuizResult();
    const { data: savedRows, error: savedError } = await supabaseClient
      .from("saved_items")
      .select("item_type,item_id,item_data")
      .order("created_at", { ascending: false });
    if (savedError) {
      console.error("Could not load saved items:", savedError);
      window.toast("Your account is signed in, but saved items could not be loaded.");
      return;
    }
    const { data: results, error: resultsError } = await supabaseClient
      .from("quiz_results")
      .select("id,created_at,result_data")
      .order("created_at", { ascending: false })
      .limit(25);
    if (resultsError) {
      console.error("Could not load quiz history:", resultsError);
      window.toast("Your account is signed in, but quiz history could not be loaded.");
    } else {
      renderHistory(results || []);
    }

    const cloudItems = (savedRows || []).map((row) => row.item_data);
    const cloudKeys = new Set(snapshotItems(cloudItems).keys());
    const cloudMap = snapshotItems(cloudItems);
    const merged = new Map(cloudMap);
    snapshotItems(local).forEach((item, key) => merged.set(key, item));
    replaceSavedItems(Array.from(merged.values()).map((item) => item.data));
    pendingLocalItems = Array.from(snapshotItems(local).entries())
      .filter(([key]) => !cloudKeys.has(key))
      .map(([, item]) => item);
    pendingLocalResult = localResult;
    renderImportButton();

    if (!resultsError && results && results.length) {
      const newestCloudResult = results[0].result_data;
      const currentLocalResult = localQuizResult();
      const cloudTime = Date.parse(newestCloudResult.timestamp || results[0].created_at);
      const localTime = currentLocalResult ? Date.parse(currentLocalResult.timestamp || "") : 0;
      if (!currentLocalResult || (Number.isFinite(cloudTime) && cloudTime > localTime)) {
        try {
          localStorage.setItem("cb_last_result", JSON.stringify(newestCloudResult));
          document.dispatchEvent(new Event("cb:list"));
        } catch (error) {
          console.error("Could not cache the latest account result on this device:", error);
        }
      }
    }
    dataReady = true;
  }

  async function syncSavedChanges() {
    if (!user || !dataReady || applyingRemoteItems) return;
    const next = snapshotItems(localItems());
    const previous = knownSavedItems;
    const toSave = Array.from(next.entries())
      .filter(([key, item]) => !previous.has(key) || JSON.stringify(previous.get(key).data) !== JSON.stringify(item.data))
      .map(([, item]) => item);
    const toDelete = Array.from(previous.entries()).filter(([key]) => !next.has(key)).map(([, item]) => item);
    knownSavedItems = next;

    if (toSave.length) {
      const { error } = await saveSavedRows(toSave);
      if (error) {
        console.error("Could not sync saved items:", error);
        knownSavedItems = previous;
        window.toast("A saved item could not sync. Please try again.");
        return;
      }
    }
    for (const item of toDelete) {
      const { error } = await supabaseClient.from("saved_items").delete()
        .eq("user_id", user.id)
        .eq("item_type", item.type)
        .eq("item_id", item.id);
      if (error) {
        console.error("Could not remove a saved item from the account:", error);
        knownSavedItems = previous;
        window.toast("A removed item could not sync. Please try again.");
        return;
      }
    }
  }

  async function importLocalData() {
    if (!user) return;
    const itemCount = pendingLocalItems.length;
    const hasResult = !!pendingLocalResult;
    if (!window.confirm("Import " + itemCount + " saved item" + (itemCount === 1 ? "" : "s") +
      (hasResult ? " and the latest quiz result" : "") + " from this browser to your account?")) return;

    const { error } = await saveSavedRows(pendingLocalItems);
    if (error) {
      console.error("Could not import local saved items:", error);
      window.toast("Saved items could not be imported. Please try again.");
      return;
    }
    removeImportedItemsFromGuestBackup(pendingLocalItems, false);
    if (pendingLocalResult) {
      quizSavePromise = saveQuizResult(pendingLocalResult, false);
      const importedResultId = await quizSavePromise;
      if (!importedResultId) return;
      removeImportedItemsFromGuestBackup([], true);
      pendingLocalResult = null;
    }
    pendingLocalItems = [];
    knownSavedItems = snapshotItems(localItems());
    renderImportButton();
    window.toast("Your selected data was imported.");
    await loadHistoryOnly();
  }

  function removeImportedItemsFromGuestBackup(items, removeResult) {
    try {
      const savedGuestItems = JSON.parse(localStorage.getItem(guestItemsKey) || "[]");
      const importedKeys = new Set(items.map(itemKey));
      const remaining = Array.isArray(savedGuestItems)
        ? savedGuestItems.filter((item, index) => {
          const normalized = normalizedItem(item, index);
          return !normalized || !importedKeys.has(itemKey(normalized));
        })
        : [];
      localStorage.setItem(guestItemsKey, JSON.stringify(remaining));
      if (removeResult) localStorage.removeItem(guestResultKey);
    } catch (error) {
      console.error("Could not clear imported items from the device-only backup:", error);
    }
  }

  async function loadHistoryOnly() {
    const { data, error } = await supabaseClient.from("quiz_results")
      .select("id,created_at,result_data")
      .order("created_at", { ascending: false })
      .limit(25);
    if (error) {
      console.error("Could not refresh quiz history:", error);
      window.toast("Quiz history could not be refreshed.");
      return;
    }
    renderHistory(data || []);
  }

  async function loadAdminMetrics() {
    const panel = $("#admin-metrics");
    const content = $("#admin-metrics-content");
    try {
      const { data, error } = await supabaseClient.functions.invoke("admin-metrics");
      if (error) {
        const statusCode = error.context && error.context.status;
        if (statusCode === 404) {
          panel.hidden = true;
          return;
        }
        console.error("Could not load site activity metrics:", error);
        panel.hidden = false;
        content.textContent = "Site activity metrics could not be loaded.";
        return;
      }
      const metrics = data && data.metrics;
      if (!metrics) {
        console.error("Metrics endpoint returned an unexpected response:", data);
        panel.hidden = false;
        content.textContent = "Site activity metrics returned an unexpected response.";
        return;
      }
      const number = (value) => new Intl.NumberFormat().format(Number(value) || 0);
      content.innerHTML = '<div class="admin-metrics-grid">' +
        '<div class="admin-metric"><b>' + number(metrics.registeredAccounts) + '</b>Registered accounts</div>' +
        '<div class="admin-metric"><b>' + number(metrics.totalSignIns) + '</b>Total sign-ins</div>' +
        '<div class="admin-metric"><b>' + number(metrics.signInsToday) + '</b>Sign-ins today (UTC)</div>' +
        '<div class="admin-metric"><b>' + number(metrics.signIns7d) + '</b>Sign-ins, 7 days</div>' +
        '<div class="admin-metric"><b>' + number(metrics.activeUsers7d) + '</b>Active users, 7 days</div>' +
        "</div>";
      panel.hidden = false;
    } catch (error) {
      console.error("Could not reach site activity metrics:", error);
      panel.hidden = false;
      content.textContent = "Site activity metrics could not be loaded.";
    }
  }

  async function deleteAccount() {
    if (!user || !window.confirm("Permanently delete your account, saved items, quiz history, and feedback? This cannot be undone.")) return;
    try {
      const { error } = await supabaseClient.functions.invoke("delete-account");
      if (error) {
        console.error("Could not delete the account:", error);
        window.toast("Account deletion failed. Please try again.");
        return;
      }
      try {
        localStorage.setItem(guestItemsKey, "[]");
        localStorage.removeItem(guestResultKey);
      } catch (storageError) {
        console.error("Account was deleted, but device-only backups could not be cleared:", storageError);
      }
      const { error: signOutError } = await supabaseClient.auth.signOut({ scope: "local" });
      if (signOutError) console.error("Account was deleted, but the local session could not be cleared:", signOutError);
      await applySession(null, "SIGNED_OUT");
      status.textContent = "Your account and saved data have been deleted.";
    } catch (error) {
      console.error("Could not complete account deletion:", error);
      window.toast("Account deletion failed. Please try again.");
    }
  }

  async function applySession(session, eventName) {
    const revision = ++authRevision;
    if (!session) {
      user = null;
      window.CB.user = null;
      currentUserId = null;
      accountLoadPromise = null;
      dataReady = false;
      quizSavePromise = Promise.resolve(null);
      knownSavedItems = new Map();
      pendingLocalItems = [];
      pendingLocalResult = null;
      let savedGuestItems = [];
      let savedGuestResult = null;
      try {
        const parsedItems = JSON.parse(localStorage.getItem(guestItemsKey) || "[]");
        if (Array.isArray(parsedItems)) savedGuestItems = parsedItems.filter((item) => item && typeof item === "object");
        savedGuestResult = JSON.parse(localStorage.getItem(guestResultKey) || "null");
        window.CB.saved.splice(0, window.CB.saved.length, ...savedGuestItems);
        if (savedGuestResult) localStorage.setItem("cb_last_result", JSON.stringify(savedGuestResult));
        else localStorage.removeItem("cb_last_result");
      } catch (error) {
        console.error("Could not restore device-only data after sign-out:", error);
      }
      $("#admin-metrics").hidden = true;
      $("#cloud-history-list").innerHTML = '<p class="ds-e">Sign in to see saved quiz results.</p>';
      $("#account-info").textContent = "You are signed out.";
      $("#account-menu-info").textContent = "You are signed out.";
      $("#settings-account-info").textContent = "You are signed out.";
      $("#account-signout").hidden = true;
      $("#settings-signout").hidden = true;
      showGate(eventName === "SIGNED_OUT" ? "You have signed out." : "");
      return;
    }

    user = session.user;
    window.CB.user = user;
    if (currentUserId !== user.id) {
      currentUserId = user.id;
      dataReady = false;
      status.textContent = "Loading your account…";
      setBusy(true);
      accountLoadPromise = loadAccountData();
    }
    if (accountLoadPromise) await accountLoadPromise;
    if (revision !== authRevision || !user || user.id !== session.user.id) return;
    setBusy(false);
    showApp();
    renderAccount();
    if (eventName === "SIGNED_IN") await recordActivity("sign_in");
    else if (eventName === "INITIAL_SESSION") await recordActivity("active");
    if (window.CB.cur === "dashboard") await loadAdminMetrics();
  }

  function renderConfigError(message) {
    gate.hidden = false;
    setupNotice.hidden = false;
    status.textContent = message;
    status.setAttribute("role", "alert");
    status.setAttribute("tabindex", "-1");
    status.focus();
    [submitButton, googleButton, $("#auth-mode"), $("#auth-magic")].forEach((button) => {
      button.disabled = true;
    });
    document.documentElement.classList.remove("cb-auth-pending");
    document.documentElement.classList.add("cb-auth-required");
  }

  initializeGuestBackup();
  gate.hidden = false;
  if (!window.supabase || typeof window.supabase.createClient !== "function") {
    renderConfigError(window.CB_SUPABASE_CDN_ERROR
      ? "The sign-in library could not load. Check your internet connection and reload."
      : "The sign-in library is unavailable. Reload the page or contact the site owner.");
    return;
  }
  if (!config || !config.url || !config.anonKey || config.url.indexOf("YOUR_") >= 0 || config.anonKey.indexOf("YOUR_") >= 0) {
    renderConfigError("Supabase setup is required before users can sign in.");
    return;
  }

  try {
    supabaseClient = window.supabase.createClient(config.url, config.anonKey);
  } catch (error) {
    console.error("Supabase configuration is invalid:", error);
    renderConfigError("Supabase configuration is invalid: " + errorMessage(error));
    return;
  }
  setAuthMode("signin");

  $("#auth-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    status.textContent = "";
    try {
      const result = authMode === "signup"
        ? await supabaseClient.auth.signUp({
          email: emailInput.value.trim(),
          password: passwordInput.value,
          options: { emailRedirectTo: location.href.split("#")[0] },
        })
        : await supabaseClient.auth.signInWithPassword({
          email: emailInput.value.trim(),
          password: passwordInput.value,
        });
      if (result.error) {
        status.textContent = result.error.message;
        status.setAttribute("role", "alert");
      } else if (authMode === "signup" && !result.data.session) {
        status.textContent = "Check your email to confirm your new account, then return here to sign in.";
      } else if (!result.data.session) {
        status.textContent = "Sign-in started. Follow the instructions in your email.";
      }
    } catch (error) {
      console.error("Email authentication failed:", error);
      status.textContent = "Email sign-in could not be completed: " + errorMessage(error);
      status.setAttribute("role", "alert");
    } finally {
      setBusy(false);
    }
  });

  $("#auth-mode").addEventListener("click", () => {
    setAuthMode(authMode === "signup" ? "signin" : "signup");
    status.textContent = "";
  });

  $("#auth-magic").addEventListener("click", async () => {
    if (busy) return;
    if (!emailInput.value.trim()) {
      status.textContent = "Enter your email address first.";
      status.setAttribute("role", "alert");
      emailInput.focus();
      return;
    }
    setBusy(true);
    try {
      const { error } = await supabaseClient.auth.signInWithOtp({
        email: emailInput.value.trim(),
        options: { emailRedirectTo: location.href.split("#")[0], shouldCreateUser: true },
      });
      if (error) {
        console.error("Could not send an email sign-in link:", error);
        status.textContent = error.message;
        status.setAttribute("role", "alert");
      } else {
        status.textContent = "Check your email for a secure sign-in link.";
      }
    } catch (error) {
      console.error("Could not reach email sign-in:", error);
      status.textContent = "The sign-in link could not be sent: " + errorMessage(error);
      status.setAttribute("role", "alert");
    } finally {
      setBusy(false);
    }
  });

  googleButton.addEventListener("click", async () => {
    if (busy) return;
    setBusy(true);
    try {
      const { error } = await supabaseClient.auth.signInWithOAuth({
        provider: "google",
        options: { redirectTo: location.href.split("#")[0] },
      });
      if (error) {
        console.error("Google authentication failed:", error);
        status.textContent = error.message;
        status.setAttribute("role", "alert");
        setBusy(false);
      }
    } catch (error) {
      console.error("Google authentication could not be started:", error);
      status.textContent = "Google sign-in could not be started: " + errorMessage(error);
      status.setAttribute("role", "alert");
      setBusy(false);
    }
  });

  $("#import-local").addEventListener("click", importLocalData);
  $("#delete-account").addEventListener("click", deleteAccount);
  $("#account-signout").addEventListener("click", async () => {
    try {
      const { error } = await supabaseClient.auth.signOut();
      if (error) {
        console.error("Could not sign out:", error);
        window.toast("Sign-out failed. Please try again.");
      }
    } catch (error) {
      console.error("Could not reach sign-out:", error);
      window.toast("Sign-out failed. Please try again.");
    }
  });
  $("#settings-signout").addEventListener("click", async () => {
    try {
      const { error } = await supabaseClient.auth.signOut();
      if (error) {
        console.error("Could not sign out:", error);
        window.toast("Sign-out failed. Please try again.");
      }
    } catch (error) {
      console.error("Could not reach sign-out:", error);
      window.toast("Sign-out failed. Please try again.");
    }
  });

  document.addEventListener("cb:list", () => {
    if (!user || !dataReady || applyingRemoteItems) return;
    queuedSave = queuedSave.then(syncSavedChanges).catch((error) => {
      console.error("Could not synchronize saved items:", error);
      window.toast("Saved items could not sync. Please try again.");
    });
  });

  const previousQuizComplete = window.CB_onQuizComplete;
  window.CB_onQuizComplete = (result) => {
    if (typeof previousQuizComplete === "function") previousQuizComplete(result);
    quizSavePromise = saveQuizResult(result, true);
  };
  const previousRate = window.cbRate;
  window.cbRate = (helpful) => {
    if (typeof previousRate === "function") previousRate(helpful);
    void submitFeedback(Boolean(helpful));
  };

  const previousRoute = window.CB.onRoute;
  window.CB.onRoute = function (route) {
    if (typeof previousRoute === "function") previousRoute.apply(this, arguments);
    if (route === "dashboard" && user) void loadAdminMetrics();
  };

  supabaseClient.auth.onAuthStateChange((eventName, session) => {
    if (eventName === "SIGNED_OUT") {
      void applySession(null, eventName).catch((error) => {
        console.error("Could not finish signing out:", error);
        showGate("Sign-out completed, but local account data could not be refreshed.", true);
      });
      return;
    }
    if (session && (eventName === "SIGNED_IN" || eventName === "INITIAL_SESSION")) {
      setTimeout(() => {
        void applySession(session, eventName).catch((error) => {
          console.error("Could not load the signed-in account:", error);
          setBusy(false);
          showGate("Your account is signed in, but account data could not be loaded.", true);
        });
      }, 0);
    }
  });

  supabaseClient.auth.getSession().then(({ data, error }) => {
    if (error) {
      console.error("Could not check the current sign-in session:", error);
      showGate("Could not check your sign-in session. Reload the page and try again.", true);
      return;
    }
    return applySession(data.session, "INITIAL_SESSION");
  }).catch((error) => {
    console.error("Could not check the current sign-in session:", error);
    showGate("Could not check your sign-in session. Reload the page and try again.", true);
  });
})();
