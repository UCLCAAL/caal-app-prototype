const form = document.getElementById("loginForm");
const errorBox = document.getElementById("loginError");

form.addEventListener("submit", async (e) => {
  e.preventDefault();

  const username = document.getElementById("username").value;
  const password = document.getElementById("password").value;

  try {
    const res = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ username, password })
    });

    const data = await res.json();

    if (!res.ok || !data.ok) {
      errorBox.textContent = data.error || t("login_failed", "Login failed");
      return;
    }

    // Login page language is temporary only.
    // After login, home.html should use the logged-in user's preferred language.
    window.clearStoredLanguage?.();
    window.setStoredLanguageUserId?.(null);

    // bootstrap langauge before redirecting to home
    const preferredLang =
      data.session?.profile?.preferred_language ||
      data.profile?.preferred_language ||
      data.user?.preferred_language ||
      null;

    window.clearStoredLanguage?.();
    window.setStoredLanguageUserId?.(null);

    if (preferredLang) {
      localStorage.setItem("caal_ui_language_bootstrap", preferredLang);
    }

    // Only this fixed internal destination is accepted. Other logins retain the home page.
    const params = new URLSearchParams(window.location.search);
    const next = params.get("next"), id = params.get("concept_id");
    if (next === "extents") {
      const target = new URL("cultural-period-extents.html", window.location.href);
      if (/^CP-[1-3]-[0-9]{4,8}$/.test(id || "")) target.searchParams.set("concept_id", id);
      window.location.href = target.href;
    } else window.location.href = next === "viewer" ? "viewer.html" : "home.html";
  } catch (err) {
    errorBox.textContent = t("server_error", "Server error");
    console.error(err);
  }
});