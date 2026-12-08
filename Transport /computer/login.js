const form = document.getElementById("login-form");
const button = document.getElementById("login-button");
const message = document.getElementById("login-message");

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  button.disabled = true;
  message.textContent = "";
  try {
    const response = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: document.getElementById("login-email").value,
        password: document.getElementById("login-password").value,
      }),
    });
    const result = await response.json();
    if (!response.ok) {
      throw new Error(result.error || "Sign-in failed.");
    }
    const destinations = {
      rider: "/c.html",
      driver: "/driver.html",
      admin: "/dashboard.html",
    };
    window.location.assign(destinations[result.user.role] || "/login.html");
  } catch (error) {
    message.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});
