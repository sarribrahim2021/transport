const pageMessage = document.getElementById("page-message");
const profileForm = document.getElementById("profile-form");
const driverProfileFields = document.getElementById("profile-driver-fields");
const adminSection = document.getElementById("admin-section");
const personalBookingsSection = document.getElementById("personal-bookings-section");
let currentUser = null;
let adminUsers = [];
let adminMap = null;
let adminMapReady = false;
let adminMapFitToData = false;
let adminLiveSnapshot = null;
const adminLiveMarkers = new Map();
const activeAdminBookingStatuses = new Set([
  "pending_dispatch",
  "offered",
  "assigned",
  "accepted",
  "arrived_pickup",
  "in_progress",
  "awaiting_rider_confirmation",
]);

async function api(url, options = {}) {
  const headers = { Accept: "application/json", ...options.headers };
  if (options.body) {
    headers["Content-Type"] = "application/json";
  }
  const response = await fetch(url, { ...options, headers });
  const result = await response.json();
  if (!response.ok) {
    throw new Error(result.error || "The request could not be completed.");
  }
  return result;
}

function showMessage(target, text, isSuccess = false) {
  target.textContent = text;
  target.classList.toggle("success", isSuccess);
}

function fillProfile(user) {
  const fields = profileForm.elements;
  for (const field of [
    "name",
    "email",
    "phone",
    "emergencyContactName",
    "emergencyContactPhone",
    "vehicleType",
    "vehicleRegistration",
    "driverLicenseNumber",
  ]) {
    fields.namedItem(field).value = user[field] || "";
  }
  const isDriver = user.role === "driver";
  driverProfileFields.hidden = !isDriver;
  for (const field of ["vehicleType", "vehicleRegistration", "driverLicenseNumber"]) {
    fields.namedItem(field).required = isDriver;
  }
}

function appendTextCell(row, value) {
  const cell = document.createElement("td");
  cell.textContent = value || "—";
  row.append(cell);
  return cell;
}

function renderPersonalBookings(bookings, role) {
  const container = document.getElementById("personal-bookings");
  container.replaceChildren();
  if (!bookings.length) {
    const empty = document.createElement("p");
    empty.className = "empty-state";
    empty.textContent = "No bookings are linked to this account yet.";
    container.append(empty);
    return;
  }
  for (const booking of bookings) {
    const card = document.createElement("article");
    card.className = "booking-card";
    const title = document.createElement("h3");
    title.textContent = `${booking.rideName} · ${booking.status.replaceAll("_", " ")}`;
    const reference = document.createElement("small");
    reference.textContent = `Booking ${booking.id}`;
    const route = document.createElement("p");
    route.textContent = `${booking.pickup} → ${booking.destination}`;
    const distance = document.createElement("p");
    const km = booking.actualKm || booking.estimatedKm;
    distance.textContent = `${km.toFixed(1)} km · ${booking.currency} ${booking.finalFare ?? booking.estimatedFare}`;
    card.append(title, reference, route, distance);
    if (role === "rider" && !["completed", "cancelled"].includes(booking.status)) {
      const trackingLink = document.createElement("a");
      trackingLink.className = "secondary-button";
      trackingLink.href = `/tracking.html?booking=${encodeURIComponent(booking.id)}`;
      trackingLink.textContent = "Track this ride";
      card.append(trackingLink);
    }
    if (role === "driver" && booking.customer) {
      const rider = document.createElement("p");
      rider.textContent = `Rider: ${booking.customer.name} · ${booking.customer.phone}`;
      card.append(rider);
    }
    if (role === "rider" && booking.driver) {
      const driver = document.createElement("p");
      driver.textContent = `Driver: ${booking.driver.name} · ${booking.driver.phone} · ${booking.driver.vehicleType} · ${booking.driver.vehicleRegistration}`;
      card.append(driver);
      if (booking.driver.location) {
        const mapLink = document.createElement("a");
        mapLink.href = `https://www.google.com/maps?q=${booking.driver.location.lat},${booking.driver.location.lng}`;
        mapLink.target = "_blank";
        mapLink.rel = "noopener noreferrer";
        mapLink.textContent = "View driver's latest shared location";
        card.append(mapLink);
      } else if (booking.driver) {
        const location = document.createElement("small");
        location.textContent = "Driver location is not currently being shared.";
        card.append(location);
      }
    }
    if (role === "rider" && booking.status === "awaiting_rider_confirmation") {
      const confirm = document.createElement("button");
      confirm.className = "primary-button";
      confirm.type = "button";
      confirm.textContent = "Confirm trip completed";
      confirm.addEventListener("click", async () => {
        confirm.disabled = true;
        try {
          await api(`/api/account/bookings/${encodeURIComponent(booking.id)}/confirm`, {
            method: "POST",
            body: JSON.stringify({}),
          });
          if (booking.paymentMethod === "wave") {
            await startWavePayment(booking.id);
          } else {
            showMessage(pageMessage, "Trip completion confirmed. Pay the final fare to your driver.", true);
          }
          await loadPersonalBookings();
        } catch (error) {
          showMessage(pageMessage, error.message);
          confirm.disabled = false;
        }
      });
      card.append(confirm);
    }
    if (
      role === "rider" &&
      booking.status === "completed" &&
      booking.paymentMethod === "wave" &&
      booking.paymentStatus !== "succeeded"
    ) {
      const pay = document.createElement("button");
      pay.className = "secondary-button";
      pay.type = "button";
      pay.textContent = "Pay with Wave";
      pay.addEventListener("click", () => void startWavePayment(booking.id));
      card.append(pay);
      const paymentNote = document.createElement("small");
      paymentNote.textContent = booking.paymentStatus === "not_started"
        ? "Online payment has not started."
        : `Payment status: ${booking.paymentStatus}`;
      card.append(paymentNote);
    }
    container.append(card);
  }
}

async function startWavePayment(bookingId) {
  try {
    const result = await api(`/api/bookings/${encodeURIComponent(bookingId)}/wave-checkout`, {
      method: "POST",
    });
    window.location.assign(result.checkoutUrl);
  } catch (error) {
    showMessage(`${error.message} No online payment was taken.`);
  }
}

async function loadPersonalBookings() {
  const result = await api("/api/account/bookings");
  renderPersonalBookings(result.bookings, currentUser.role);
}

function renderAdminMetrics(bookings, users) {
  const dateKey = (value) => {
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return "";
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Africa/Banjul",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(date);
  };
  const today = dateKey(Date.now());
  const todaysBookings = bookings.filter((booking) => dateKey(booking.createdAt) === today);
  const completedToday = bookings.filter(
    (booking) => booking.status === "completed" && booking.completedAt && dateKey(booking.completedAt) === today,
  );
  const active = bookings.filter((booking) =>
    ["assigned", "accepted", "arrived_pickup", "in_progress", "awaiting_rider_confirmation"].includes(booking.status),
  );
  const awaitingDispatch = bookings.filter((booking) =>
    ["pending_dispatch", "offered"].includes(booking.status),
  );
  const dailyFare = completedToday.reduce((total, booking) => total + (booking.finalFare || 0), 0);
  const onlineDrivers = users.filter((user) =>
    user.role === "driver" &&
    user.driverVerificationStatus === "approved" &&
    user.currentLocation,
  ).length;
  const metrics = [
    ["Bookings today", String(todaysBookings.length)],
    ["Awaiting driver", String(awaitingDispatch.length)],
    ["Active trips", String(active.length)],
    ["Drivers sharing location", String(onlineDrivers)],
    ["Completed fare today", `GMD ${dailyFare.toLocaleString("en-GM")}`],
  ];
  const container = document.getElementById("admin-metrics");
  container.replaceChildren();
  for (const [label, value] of metrics) {
    const item = document.createElement("article");
    item.className = "metric-card";
    const caption = document.createElement("small");
    caption.textContent = label;
    const amount = document.createElement("strong");
    amount.textContent = value;
    item.append(caption, amount);
    container.append(item);
  }
}

function addAdminMapMarker(key, type, label, title, detail, location, nextMarkerKeys) {
  if (
    !location ||
    !Number.isFinite(location.lat) ||
    !Number.isFinite(location.lng) ||
    location.lat < -90 ||
    location.lat > 90 ||
    location.lng < -180 ||
    location.lng > 180
  ) return;
  nextMarkerKeys.add(key);
  const popupContent = document.createElement("div");
  popupContent.className = "admin-map-popup";
  const popupTitle = document.createElement("strong");
  popupTitle.textContent = title;
  const popupDetail = document.createElement("span");
  popupDetail.textContent = detail;
  popupContent.append(popupTitle, popupDetail);

  const existing = adminLiveMarkers.get(key);
  if (existing) {
    existing.setLngLat([location.lng, location.lat]);
    existing.getElement().setAttribute("aria-label", title);
    existing.getElement().title = title;
    existing.getPopup().setDOMContent(popupContent);
    return;
  }

  const element = document.createElement("button");
  element.type = "button";
  element.className = `admin-map-marker ${type}`;
  element.textContent = label;
  element.setAttribute("aria-label", title);
  element.title = title;

  const marker = new maplibregl.Marker({
    element,
    anchor: "bottom",
    offset: type === "driver" ? [-20, 0] : [0, 0],
  })
    .setLngLat([location.lng, location.lat])
    .setPopup(new maplibregl.Popup({ offset: 20 }).setDOMContent(popupContent))
    .addTo(adminMap);
  adminLiveMarkers.set(key, marker);
}

function renderAdminLiveMap() {
  if (!adminLiveSnapshot) return;
  const status = document.getElementById("admin-live-status");
  if (!window.maplibregl) {
    status.textContent = "The map library did not load. Driver and booking data is still available in the tables below.";
    return;
  }
  if (!adminMap) {
    try {
      adminMap = new maplibregl.Map({
        container: "admin-live-map",
        style: "https://tiles.openfreemap.org/styles/liberty",
        center: [-16.65, 13.45],
        zoom: 10,
        scrollZoom: false,
        attributionControl: false,
      });
      adminMap.addControl(new maplibregl.NavigationControl(), "top-right");
      adminMap.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-right");
      adminMap.on("load", () => {
        adminMapReady = true;
        renderAdminLiveMap();
      });
      adminMap.on("error", (event) => {
        if (adminMapReady) return;
        console.warn("Admin map failed to load:", event.error?.message || event.message);
        status.textContent = "Map tiles could not load. Driver and booking data is still available in the tables below.";
      });
    } catch (error) {
      console.error("Admin map could not be initialized:", error.message);
      status.textContent = "The live map could not be initialized. Driver and booking data is still available in the tables below.";
    }
    return;
  }
  if (!adminMapReady) return;

  const { bookings, users } = adminLiveSnapshot;
  const nextMarkerKeys = new Set();
  const drivers = users.filter((user) =>
    user.role === "driver" &&
    user.driverVerificationStatus === "approved" &&
    user.currentLocation,
  );
  const activeBookings = bookings.filter((booking) => activeAdminBookingStatuses.has(booking.status));

  for (const driver of drivers) {
    const updated = driver.locationUpdatedAt ? new Date(driver.locationUpdatedAt) : null;
    const updatedLabel = updated && Number.isFinite(updated.getTime())
      ? `Location updated ${updated.toLocaleTimeString()}`
      : "Recent location";
    addAdminMapMarker(
      `driver-${driver.id}`,
      "driver",
      "D",
      driver.name || "Approved driver",
      updatedLabel,
      driver.currentLocation,
      nextMarkerKeys,
    );
  }

  for (const booking of activeBookings) {
    const reference = String(booking.id || "").slice(0, 8);
    addAdminMapMarker(
      `booking-${booking.id}-pickup`,
      "pickup",
      "P",
      `Ride ${reference} pickup`,
      booking.pickup || "Pickup point",
      booking.pickupLocation,
      nextMarkerKeys,
    );
    addAdminMapMarker(
      `booking-${booking.id}-destination`,
      "destination",
      "→",
      `Ride ${reference} destination`,
      booking.destination || "Destination",
      booking.destinationLocation,
      nextMarkerKeys,
    );
  }

  for (const [key, marker] of adminLiveMarkers) {
    if (!nextMarkerKeys.has(key)) {
      marker.remove();
      adminLiveMarkers.delete(key);
    }
  }

  if (!adminMapFitToData && nextMarkerKeys.size > 0) {
    const bounds = new maplibregl.LngLatBounds();
    for (const marker of adminLiveMarkers.values()) {
      bounds.extend(marker.getLngLat());
    }
    adminMap.fitBounds(bounds, { padding: 56, maxZoom: 13, duration: 500 });
    adminMapFitToData = true;
  }

  const updatedAt = new Date().toLocaleTimeString();
  status.textContent = `Updated ${updatedAt} · ${drivers.length} driver${drivers.length === 1 ? "" : "s"} sharing location · ${activeBookings.length} active ride${activeBookings.length === 1 ? "" : "s"} · refreshes every 10 seconds.`;
}

function renderAdminUsers(users) {
  const body = document.getElementById("admin-users");
  body.replaceChildren();
  for (const user of users) {
    const row = document.createElement("tr");
    const nameCell = appendTextCell(row, user.name);
    const role = document.createElement("small");
    role.textContent = user.role;
    nameCell.append(role);
    appendTextCell(row, user.email);
    appendTextCell(row, user.phone);
    const detailsCell = document.createElement("td");
    const details = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent = "View details";
    const text = document.createElement("small");
    text.textContent = [
      user.emergencyContactName && `Emergency: ${user.emergencyContactName} · ${user.emergencyContactPhone}`,
      user.vehicleType && `Vehicle: ${user.vehicleType} · ${user.vehicleRegistration}`,
      user.driverLicenseNumber && `Licence: ${user.driverLicenseNumber}`,
      user.role === "driver" && `Photo verification: ${(user.driverVerificationStatus || "not_submitted").replaceAll("_", " ")}`,
      user.role === "driver" && `Availability: ${user.isOnline ? "online" : "offline"}`,
      user.role === "driver" && user.driverVerificationConsentAt && "Driver consent recorded",
      user.role === "driver" && user.driverVerificationReviewNote,
    ].filter(Boolean).join(" | ") || "No additional profile details.";
    details.append(summary, text);
    detailsCell.append(details);
    if (user.role === "driver" && user.driverVerificationSubmittedAt) {
      const profileImage = document.createElement("img");
      profileImage.className = "verification-thumbnail";
      profileImage.src = `/api/admin/drivers/${encodeURIComponent(user.id)}/verification/profile`;
      profileImage.alt = `${user.name}'s submitted driver profile photo`;
      profileImage.loading = "lazy";
      detailsCell.append(profileImage);
    }
    if (user.role === "driver" && user.driverVerificationStatus === "pending_review") {
      const review = document.createElement("details");
      review.className = "driver-verification-review";
      review.open = true;
      const reviewSummary = document.createElement("summary");
      reviewSummary.textContent = "Compare profile photo and live selfie";
      const images = document.createElement("div");
      images.className = "verification-images";
      for (const [kind, label] of [["profile", "Uploaded profile photo"], ["capture", "Temporary live selfie"]]) {
        const figure = document.createElement("figure");
        const caption = document.createElement("figcaption");
        caption.textContent = label;
        const image = document.createElement("img");
        image.src = `/api/admin/drivers/${encodeURIComponent(user.id)}/verification/${kind}`;
        image.alt = `${user.name}: ${label.toLowerCase()}`;
        image.loading = "lazy";
        figure.append(caption, image);
        images.append(figure);
      }
      const noteLabel = document.createElement("label");
      noteLabel.className = "verification-review-note";
      noteLabel.textContent = "Review note (optional)";
      const note = document.createElement("textarea");
      note.maxLength = 300;
      note.rows = 2;
      noteLabel.append(note);
      const controls = document.createElement("div");
      controls.className = "verification-review-actions";
      for (const [decision, label] of [["approve", "Approve driver"], ["reject", "Reject and request new photos"]]) {
        const action = document.createElement("button");
        action.className = decision === "approve" ? "primary-button" : "secondary-button";
        action.type = "button";
        action.textContent = label;
        action.addEventListener("click", async () => {
          for (const control of controls.querySelectorAll("button")) control.disabled = true;
          try {
            await api(`/api/admin/drivers/${encodeURIComponent(user.id)}/verification`, {
              method: "POST",
              body: JSON.stringify({ decision, note: note.value }),
            });
            showMessage(
              pageMessage,
              decision === "approve"
                ? `${user.name} is approved to drive. The live capture was deleted.`
                : `${user.name} was asked to submit new photos. The live capture was deleted.`,
              true,
            );
            await loadAdminData();
          } catch (error) {
            showMessage(pageMessage, error.message);
            for (const control of controls.querySelectorAll("button")) control.disabled = false;
          }
        });
        controls.append(action);
      }
      review.append(reviewSummary, images, noteLabel, controls);
      detailsCell.append(review);
    }
    row.append(detailsCell);
    body.append(row);
  }
}

function renderAdminBookings(bookings, drivers) {
  const body = document.getElementById("admin-bookings");
  body.replaceChildren();
  for (const booking of bookings) {
    const row = document.createElement("tr");
    const tripCell = appendTextCell(row, booking.pickup);
    const destination = document.createElement("small");
    destination.textContent = `To: ${booking.destination}`;
    const reference = document.createElement("small");
    reference.textContent = `${booking.status} · ${booking.id}`;
    tripCell.append(destination, reference);

    const riderCell = appendTextCell(row, `${booking.name} · ${booking.phone}`);
    const emergency = [
      booking.emergencyContactName,
      booking.emergencyContactPhone,
    ].filter(Boolean).join(" · ");
    const accountEmergency = [
      booking.customerAccount?.emergencyContactName,
      booking.customerAccount?.emergencyContactPhone,
    ].filter(Boolean).join(" · ");
    const emergencyDetail = document.createElement("small");
    emergencyDetail.textContent = `Emergency: ${emergency || accountEmergency || "Not provided"}`;
    riderCell.append(emergencyDetail);

    const fareCell = appendTextCell(
      row,
      `${booking.actualKm ?? booking.estimatedKm} km · ${booking.currency} ${booking.finalFare ?? booking.estimatedFare}`,
    );
    const split = document.createElement("small");
    split.textContent = `Driver share: ${booking.driverShare ?? booking.estimatedDriverShare ?? "pending"} · Admin share: ${booking.adminShare ?? booking.estimatedAdminShare ?? "pending"}`;
    fareCell.append(split);

    const driverCell = appendTextCell(row, booking.driverAccount?.name || "Unassigned");
    if (booking.driverAccount) {
      const driverDetails = document.createElement("small");
      driverDetails.textContent = `${booking.driverAccount.phone} · ${booking.driverAccount.vehicleRegistration} · Licence ${booking.driverAccount.driverLicenseNumber}`;
      driverCell.append(driverDetails);
      const location = booking.driverAccount.currentLocation;
      if (location) {
        const tracking = document.createElement("a");
        tracking.href = `https://www.google.com/maps?q=${location.lat},${location.lng}`;
        tracking.target = "_blank";
        tracking.rel = "noopener noreferrer";
        tracking.textContent = `View live location (${location.lat.toFixed(5)}, ${location.lng.toFixed(5)})`;
        driverCell.append(tracking);
      } else {
        const tracking = document.createElement("small");
        tracking.textContent = "Location not recently shared";
        driverCell.append(tracking);
      }
    }

    const assignmentCell = document.createElement("td");
    const select = document.createElement("select");
    select.setAttribute("aria-label", `Assign driver for booking ${booking.id}`);
    const unassigned = document.createElement("option");
    unassigned.value = "";
    unassigned.textContent = "Unassigned";
    select.append(unassigned);
    if (
      booking.driverAccount &&
      !drivers.some((driver) => driver.id === booking.driverAccount.id)
    ) {
      const currentDriver = document.createElement("option");
      currentDriver.value = booking.driverAccount.id;
      currentDriver.textContent = `${booking.driverAccount.name} (not online)`;
      currentDriver.disabled = true;
      select.append(currentDriver);
    }
    for (const driver of drivers) {
      const option = document.createElement("option");
      option.value = driver.id;
      option.textContent = driver.name;
      select.append(option);
    }
    select.value = booking.driverAccount?.id || "";
    select.addEventListener("change", async () => {
      select.disabled = true;
      try {
        await api(`/api/admin/bookings/${encodeURIComponent(booking.id)}/assign`, {
          method: "POST",
          body: JSON.stringify({ driverId: select.value }),
        });
        showMessage(pageMessage, "Driver assignment saved.", true);
        await loadAdminData();
      } catch (error) {
        showMessage(pageMessage, error.message);
        select.disabled = false;
      }
    });
    assignmentCell.append(select);
    row.append(assignmentCell);
    body.append(row);
  }
}

async function loadAdminData() {
  const [userResult, bookingResult] = await Promise.all([
    api("/api/admin/users"),
    api("/api/admin/bookings"),
  ]);
  adminUsers = userResult.users;
  renderAdminUsers(adminUsers);
  renderAdminMetrics(bookingResult.bookings, adminUsers);
  renderAdminBookings(
    bookingResult.bookings,
    adminUsers.filter((user) =>
      user.role === "driver" &&
      user.driverVerificationStatus === "approved" &&
      user.isOnline,
    ),
  );
  adminLiveSnapshot = { bookings: bookingResult.bookings, users: adminUsers };
  renderAdminLiveMap();
}

async function loadDashboard() {
  let result;
  try {
    result = await api("/api/auth/me");
  } catch {
    window.location.replace("/login.html");
    return;
  }
  currentUser = result.user;
  if (currentUser.role === "driver") {
    window.location.replace("/driver.html");
    return;
  }
  document.getElementById("dashboard-title").textContent = `Hello, ${currentUser.name}`;
  document.getElementById("dashboard-role").textContent = currentUser.role;
  fillProfile(currentUser);

  if (currentUser.role === "admin") {
    adminSection.hidden = false;
    personalBookingsSection.hidden = true;
    try {
      await loadAdminData();
      window.setInterval(() => {
        void loadAdminData().catch((error) => showMessage(pageMessage, error.message));
      }, 10000);
    } catch (error) {
      showMessage(pageMessage, error.message);
    }
    return;
  }
  document.getElementById("personal-bookings-caption").textContent =
    currentUser.role === "driver"
      ? "Trips assigned to you. Rider contact details are shown only for your assigned bookings."
      : "Bookings created while signed in to your rider account.";
  try {
    await loadPersonalBookings();
    if (currentUser.role === "rider") {
      window.setInterval(() => {
        void loadPersonalBookings().catch((error) => showMessage(pageMessage, error.message));
      }, 10000);
    }
  } catch (error) {
    showMessage(pageMessage, error.message);
  }
}

profileForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(profileForm));
  try {
    const result = await api("/api/account/profile", {
      method: "PATCH",
      body: JSON.stringify(data),
    });
    currentUser = result.user;
    fillProfile(currentUser);
    document.getElementById("dashboard-title").textContent = `Hello, ${currentUser.name}`;
    showMessage(pageMessage, "Profile saved.", true);
  } catch (error) {
    showMessage(pageMessage, error.message);
  }
});

document.getElementById("password-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(event.currentTarget));
  try {
    await api("/api/account/password", {
      method: "POST",
      body: JSON.stringify(data),
    });
    window.location.assign("/login.html?changed=1");
  } catch (error) {
    showMessage(pageMessage, error.message);
  }
});

function updateNewUserRoleFields() {
  const isDriver = document.getElementById("new-user-role").value === "driver";
  const wrapper = document.getElementById("new-user-driver-fields");
  wrapper.hidden = !isDriver;
  for (const field of ["vehicleType", "vehicleRegistration", "driverLicenseNumber"]) {
    document.querySelector(`#create-user-form [name="${field}"]`).required = isDriver;
  }
}

document.getElementById("new-user-role").addEventListener("change", updateNewUserRoleFields);
document.getElementById("create-user-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const data = Object.fromEntries(new FormData(form));
  try {
    const result = await api("/api/admin/users", {
      method: "POST",
      body: JSON.stringify(data),
    });
    form.reset();
    updateNewUserRoleFields();
    showMessage(pageMessage, `Created ${result.user.role} account for ${result.user.email}. Share its initial password securely outside this app.`, true);
    await loadAdminData();
  } catch (error) {
    showMessage(pageMessage, error.message);
  }
});

document.getElementById("logout-button").addEventListener("click", async () => {
  try {
    await api("/api/auth/logout", { method: "POST" });
  } finally {
    window.location.assign("/login.html");
  }
});

updateNewUserRoleFields();
void loadDashboard();
