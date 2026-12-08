const welcomeScreen = document.querySelector(".welcome-screen");
const rideLink = document.querySelector(".welcome-cta");

rideLink.addEventListener("click", (event) => {
  if (
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  ) {
    return;
  }

  event.preventDefault();
  welcomeScreen.classList.add("is-leaving");
  window.setTimeout(() => {
    const bookingUrl = new URL(rideLink.href, window.location.href);
    bookingUrl.searchParams.set("fresh", String(Date.now()));
    window.location.assign(bookingUrl.href);
  }, 240);
});
