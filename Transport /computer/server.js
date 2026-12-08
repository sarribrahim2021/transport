const http = require("node:http");
const path = require("node:path");
const fs = require("node:fs/promises");
const { existsSync } = require("node:fs");
const {
  createHash,
  createHmac,
  randomBytes,
  randomInt,
  randomUUID,
  scrypt,
  timingSafeEqual,
} = require("node:crypto");
const { URL } = require("node:url");
const { promisify } = require("node:util");
const nodemailer = require("nodemailer");
const scryptAsync = promisify(scrypt);

if (existsSync(path.join(__dirname, ".env"))) {
  process.loadEnvFile(path.join(__dirname, ".env"));
}

const HOST = process.env.HOST || "127.0.0.1";
const PORT = Number(process.env.PORT || 3000);
const APP_BASE_URL = process.env.APP_BASE_URL || process.env.RENDER_EXTERNAL_URL || "";
const WAVE_API_KEY = process.env.WAVE_API_KEY || "";
const WAVE_SIGNING_SECRET = process.env.WAVE_SIGNING_SECRET || "";
const WAVE_CURRENCY = process.env.WAVE_CURRENCY || "";
const RATE_PER_KM = Number(process.env.RATE_PER_KM || 150);
const GMAIL_USER = process.env.GMAIL_USER?.trim() || "";
const GMAIL_APP_PASSWORD = (process.env.GMAIL_APP_PASSWORD || "").replace(/\s/g, "");
const BOOKING_NOTIFICATION_EMAIL = process.env.BOOKING_NOTIFICATION_EMAIL?.trim() || "";
const BOOTSTRAP_ADMIN_EMAIL = process.env.BOOTSTRAP_ADMIN_EMAIL?.trim().toLowerCase() || "";
const BOOTSTRAP_ADMIN_PASSWORD = process.env.BOOTSTRAP_ADMIN_PASSWORD || "";
const TWILIO_ACCOUNT_SID = process.env.TWILIO_ACCOUNT_SID?.trim() || "";
const TWILIO_AUTH_TOKEN = process.env.TWILIO_AUTH_TOKEN || "";
const TWILIO_MESSAGING_SERVICE_SID = process.env.TWILIO_MESSAGING_SERVICE_SID?.trim() || "";
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const BOOKINGS_FILE = path.join(DATA_DIR, "bookings.json");
const USERS_FILE = path.join(DATA_DIR, "users.json");
const DRIVER_VERIFICATION_DIR = path.join(DATA_DIR, "driver-verification");
const MAX_BODY_BYTES = 16_384;
const MAX_DRIVER_IMAGE_BYTES = 2 * 1024 * 1024;
const MAX_DRIVER_VERIFICATION_BODY_BYTES =
  Math.ceil(MAX_DRIVER_IMAGE_BYTES * 4 / 3) * 2 + 16_384;
const DEFAULT_CURRENCY = "GMD";
const DRIVER_SHARE_PERCENT = 50;
const SESSION_COOKIE = "ride_session";
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const REGISTRATION_OTP_TTL_MS = 5 * 60 * 1000;
const REGISTRATION_OTP_MAX_ATTEMPTS = 5;
const REGISTRATION_OTP_WINDOW_MS = 60 * 60 * 1000;
const REGISTRATION_OTP_MAX_PER_PHONE = 3;
const MAX_PENDING_RIDER_REGISTRATIONS = 500;
const sessions = new Map();
const loginAttempts = new Map();
const registrationAttempts = new Map();
const registrationOtpAttempts = new Map();
const pendingRiderRegistrations = new Map();
const driverVerificationOperations = new Set();
const registrationOtpSecret = randomBytes(32);

const rideTypes = {
  mini: { name: "Go Standard", ratePerKm: RATE_PER_KM, capacity: 4 },
  comfort: { name: "Go Comfort", ratePerKm: RATE_PER_KM, capacity: 4 },
  xl: { name: "Go XL", ratePerKm: RATE_PER_KM, capacity: 6 },
};

if (!Number.isFinite(RATE_PER_KM) || RATE_PER_KM <= 0 || RATE_PER_KM > 100_000) {
  throw new Error("RATE_PER_KM must be a positive amount no greater than 100000.");
}

const staticFiles = {
  "/": { file: "welcome.html", type: "text/html; charset=utf-8" },
  "/welcome.html": { file: "welcome.html", type: "text/html; charset=utf-8" },
  "/welcome.css": { file: "welcome.css", type: "text/css; charset=utf-8" },
  "/welcome.js": { file: "welcome.js", type: "text/javascript; charset=utf-8" },
  "/c.html": { file: "c.html", type: "text/html; charset=utf-8" },
  "/c.css": { file: "c.css", type: "text/css; charset=utf-8" },
  "/c.js": { file: "c.js", type: "text/javascript; charset=utf-8" },
  "/tracking.html": { file: "tracking.html", type: "text/html; charset=utf-8" },
  "/tracking.css": { file: "tracking.css", type: "text/css; charset=utf-8" },
  "/tracking.js": { file: "tracking.js", type: "text/javascript; charset=utf-8" },
  "/manifest.webmanifest": { file: "manifest.webmanifest", type: "application/manifest+json; charset=utf-8" },
  "/service-worker.js": { file: "service-worker.js", type: "text/javascript; charset=utf-8" },
  "/pwa.js": { file: "pwa.js", type: "text/javascript; charset=utf-8" },
  "/pwa.css": { file: "pwa.css", type: "text/css; charset=utf-8" },
  "/offline.html": { file: "offline.html", type: "text/html; charset=utf-8" },
  "/icons/icon-192.png": { file: "icons/icon-192.png", type: "image/png" },
  "/icons/icon-512.png": { file: "icons/icon-512.png", type: "image/png" },
  "/icons/apple-touch-icon.png": { file: "icons/apple-touch-icon.png", type: "image/png" },
  "/icons/ride-gambia-car-192.png": { file: "icons/icon-192.png", type: "image/png" },
  "/icons/ride-gambia-car-512.png": { file: "icons/icon-512.png", type: "image/png" },
  "/icons/ride-gambia-car-apple-touch.png": { file: "icons/apple-touch-icon.png", type: "image/png" },
  "/auth.css": { file: "auth.css", type: "text/css; charset=utf-8" },
  "/login.html": { file: "login.html", type: "text/html; charset=utf-8" },
  "/login.js": { file: "login.js", type: "text/javascript; charset=utf-8" },
  "/register.html": { file: "register.html", type: "text/html; charset=utf-8" },
  "/register.js": { file: "register.js", type: "text/javascript; charset=utf-8" },
  "/driver.html": { file: "driver.html", type: "text/html; charset=utf-8" },
  "/driver.js": { file: "driver.js", type: "text/javascript; charset=utf-8" },
  "/dashboard.html": { file: "dashboard.html", type: "text/html; charset=utf-8" },
  "/dashboard.js": { file: "dashboard.js", type: "text/javascript; charset=utf-8" },
};

let bookings = [];
let users = [];
const riderLocations = new Map();
let saveQueue = Promise.resolve();
let userSaveQueue = Promise.resolve();

function sendJson(response, status, data) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(JSON.stringify(data));
}

function sendError(response, status, message) {
  sendJson(response, status, { error: message });
}

function normalizeEmail(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function isValidEmail(email) {
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function isValidPhone(phone) {
  const digits = phone.replace(/\D/g, "");
  const localDigits = digits.startsWith("220") ? digits.slice(3) : digits;
  return localDigits.length >= 7 && localDigits.length <= 9;
}

function normalizeGambianPhone(phone) {
  const digits = phone.replace(/\D/g, "");
  const localDigits = digits.startsWith("220") ? digits.slice(3) : digits;
  return `+220${localDigits}`;
}

function maskPhoneNumber(phone) {
  return `${phone.slice(0, 4)}***${phone.slice(-2)}`;
}

function publicUser(user) {
  return {
    id: user.id,
    role: user.role,
    name: user.name,
    email: user.email,
    phone: user.phone,
    emergencyContactName: user.emergencyContactName || "",
    emergencyContactPhone: user.emergencyContactPhone || "",
    vehicleType: user.vehicleType || "",
    vehicleRegistration: user.vehicleRegistration || "",
    driverLicenseNumber: user.driverLicenseNumber || "",
    driverVerificationStatus: user.role === "driver"
      ? user.driverVerificationStatus || "not_submitted"
      : undefined,
    driverVerificationSubmittedAt: user.role === "driver"
      ? user.driverVerificationSubmittedAt || null
      : undefined,
    driverVerificationConsentAt: user.role === "driver"
      ? user.driverVerificationConsentAt || null
      : undefined,
    driverVerificationReviewedAt: user.role === "driver"
      ? user.driverVerificationReviewedAt || null
      : undefined,
    driverVerificationReviewNote: user.role === "driver"
      ? user.driverVerificationReviewNote || ""
      : undefined,
    isOnline: user.role === "driver" ? driverIsAvailable(user) : undefined,
    createdAt: user.createdAt,
  };
}

function driverVerificationImagePath(driverId, kind) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(driverId)) {
    return null;
  }
  const fileName = kind === "profile"
    ? "profile.jpg"
    : kind === "capture"
      ? "capture.jpg"
      : null;
  return fileName ? path.join(DRIVER_VERIFICATION_DIR, driverId, fileName) : null;
}

function decodeDriverImage(dataUrl, label) {
  const match = typeof dataUrl === "string"
    ? /^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl)
    : null;
  if (!match) {
    return { error: `${label} must be a JPEG image.` };
  }

  const image = Buffer.from(match[1], "base64");
  if (
    image.length < 4 ||
    image.length > MAX_DRIVER_IMAGE_BYTES ||
    image.toString("base64") !== match[1] ||
    image[0] !== 0xff ||
    image[1] !== 0xd8 ||
    image[2] !== 0xff ||
    image[image.length - 2] !== 0xff ||
    image[image.length - 1] !== 0xd9
  ) {
    return { error: `${label} is invalid or exceeds the 2 MB limit.` };
  }
  return { value: image };
}

async function readDriverVerificationImage(driverId, kind) {
  const filePath = driverVerificationImagePath(driverId, kind);
  if (!filePath) return null;
  try {
    return await fs.readFile(filePath);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

async function writeDriverVerificationImage(driverId, kind, image) {
  const filePath = driverVerificationImagePath(driverId, kind);
  if (!filePath) {
    throw new Error("Driver verification image path is invalid.");
  }
  await fs.mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const temporaryFile = `${filePath}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporaryFile, image, { flag: "wx", mode: 0o600 });
    await fs.rename(temporaryFile, filePath);
  } catch (error) {
    try {
      await fs.rm(temporaryFile, { force: true });
    } catch (cleanupError) {
      console.error("Temporary driver image cleanup failed:", cleanupError.message);
    }
    throw error;
  }
}

async function removeDriverVerificationImage(driverId, kind) {
  const filePath = driverVerificationImagePath(driverId, kind);
  if (!filePath) {
    throw new Error("Driver verification image path is invalid.");
  }
  try {
    await fs.unlink(filePath);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

function adminBookingView(booking) {
  const customer = users.find((user) => user.id === booking.customerAccountId);
  const driver = users.find((user) => user.id === booking.driverAccountId);
  return {
    ...booking,
    customerAccount: customer ? publicUser(customer) : null,
    driverAccount: driver
      ? {
          ...publicUser(driver),
          currentLocation: isRecentDriverLocation(driver) ? driver.currentLocation : null,
          locationUpdatedAt: driver.locationUpdatedAt || null,
        }
      : null,
  };
}

function accountBookingView(booking, user) {
  const result = {
    id: booking.id,
    status: booking.status,
    pickup: booking.pickup,
    destination: booking.destination,
    pickupLocation: booking.pickupLocation,
    destinationLocation: booking.destinationLocation,
    scheduledAt: booking.scheduledAt,
    rideName: booking.rideName,
    passengers: booking.passengers,
    estimatedKm: booking.estimatedKm,
    actualKm: booking.actualKm,
    estimatedFare: booking.estimatedFare,
    finalFare: booking.finalFare,
    currency: booking.currency,
    paymentMethod: booking.paymentMethod,
    paymentStatus: booking.paymentStatus,
    createdAt: booking.createdAt,
    offerExpiresAt: user.role === "driver" && booking.offerToDriverId === user.id
      ? booking.offerExpiresAt
      : undefined,
  };
  if (user.role === "driver") {
    result.customer = { name: booking.name, phone: booking.phone };
    result.driverShare = booking.driverShare ?? null;
    result.completedAt = booking.completedAt || null;
    const sharedLocation = booking.driverAccountId === user.id
      ? recentRiderLocation(booking)
      : null;
    result.riderLocation = sharedLocation
      ? {
          lat: sharedLocation.lat,
          lng: sharedLocation.lng,
          accuracy: sharedLocation.accuracy,
          updatedAt: sharedLocation.updatedAt,
        }
      : null;
  }
  if (user.role === "rider") {
    const driver = users.find((candidate) => candidate.id === booking.driverAccountId);
    result.driver = driver
      ? {
          id: driver.id,
          name: driver.name,
          phone: driver.phone,
          vehicleType: driver.vehicleType,
          vehicleRegistration: driver.vehicleRegistration,
          location: isRecentDriverLocation(driver)
            ? driver.currentLocation
            : null,
          locationUpdatedAt: driver.locationUpdatedAt || null,
        }
      : null;
  }
  return result;
}

async function hashPassword(password, salt = randomBytes(16)) {
  const hash = await scryptAsync(password, salt, 64);
  return {
    passwordSalt: salt.toString("hex"),
    passwordHash: Buffer.from(hash).toString("hex"),
  };
}

async function verifyPassword(password, user) {
  const salt = user ? Buffer.from(user.passwordSalt, "hex") : Buffer.alloc(16);
  const expected = user ? Buffer.from(user.passwordHash, "hex") : Buffer.alloc(64);
  const actual = Buffer.from(await scryptAsync(password, salt, 64));
  return expected.length === actual.length && timingSafeEqual(expected, actual) && Boolean(user);
}

function accountCookieOptions(request, maxAge) {
  const forwardedProtocol = request.headers["x-forwarded-proto"]?.split(",")[0].trim();
  const secure =
    request.socket.encrypted ||
    forwardedProtocol === "https" ||
    APP_BASE_URL.startsWith("https://");
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
}

function isSameOrigin(request) {
  const origin = request.headers.origin;
  if (!origin) {
    return false;
  }
  const expectedOrigin = APP_BASE_URL
    ? new URL(APP_BASE_URL).origin
    : `${request.socket.encrypted ? "https" : "http"}://${request.headers.host}`;
  return origin === expectedOrigin;
}

function getAuthenticatedUser(request) {
  const cookie = (request.headers.cookie || "")
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${SESSION_COOKIE}=`));
  if (!cookie) {
    return null;
  }
  const token = cookie.slice(SESSION_COOKIE.length + 1);
  const sessionKey = createHash("sha256").update(token).digest("hex");
  const session = sessions.get(sessionKey);
  if (!session || session.expiresAt <= Date.now()) {
    sessions.delete(sessionKey);
    return null;
  }
  return users.find((user) => user.id === session.userId) || null;
}

function createSession(request, response, user) {
  const token = randomBytes(32).toString("base64url");
  const sessionKey = createHash("sha256").update(token).digest("hex");
  const expiresAt = Date.now() + SESSION_TTL_MS;
  for (const [key, session] of sessions) {
    if (session.expiresAt <= Date.now()) {
      sessions.delete(key);
    }
  }
  sessions.set(sessionKey, { userId: user.id, expiresAt });
  const secure = request.socket.encrypted || APP_BASE_URL.startsWith("https://");
  response.setHeader(
    "Set-Cookie",
    `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_TTL_MS / 1000}${secure ? "; Secure" : ""}`,
  );
}

function clearSession(request, response) {
  const cookie = (request.headers.cookie || "")
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${SESSION_COOKIE}=`));
  if (cookie) {
    const token = cookie.slice(SESSION_COOKIE.length + 1);
    sessions.delete(createHash("sha256").update(token).digest("hex"));
  }
  response.setHeader("Set-Cookie", accountCookieOptions(request, 0));
}

function loginIsLimited(ip) {
  const attempt = loginAttempts.get(ip);
  return Boolean(attempt && attempt.blockedUntil > Date.now());
}

function recordLoginFailure(ip) {
  const now = Date.now();
  const attempt = loginAttempts.get(ip);
  if (!attempt || now - attempt.startedAt > 15 * 60 * 1000) {
    loginAttempts.set(ip, { count: 1, startedAt: now, blockedUntil: 0 });
    return;
  }
  attempt.count += 1;
  if (attempt.count >= 8) {
    attempt.blockedUntil = now + 15 * 60 * 1000;
  }
}

function consumeRegistrationAttempt(ip) {
  const now = Date.now();
  const windowMs = 15 * 60 * 1000;
  const attempt = registrationAttempts.get(ip);
  if (!attempt || now - attempt.startedAt >= windowMs) {
    registrationAttempts.set(ip, { count: 1, startedAt: now });
    return false;
  }
  if (attempt.count >= 5) {
    return true;
  }
  attempt.count += 1;
  return false;
}

function registrationOtpIsRateLimited(ip, phone) {
  const now = Date.now();
  for (const [number, attempt] of registrationOtpAttempts) {
    if (now - attempt.startedAt >= REGISTRATION_OTP_WINDOW_MS) {
      registrationOtpAttempts.delete(number);
    }
  }
  const phoneAttempt = registrationOtpAttempts.get(phone);
  if (phoneAttempt && phoneAttempt.count >= REGISTRATION_OTP_MAX_PER_PHONE) {
    return true;
  }
  if (consumeRegistrationAttempt(ip)) {
    return true;
  }
  if (phoneAttempt) {
    phoneAttempt.count += 1;
  } else {
    registrationOtpAttempts.set(phone, { count: 1, startedAt: now });
  }
  return false;
}

function prunePendingRiderRegistrations() {
  const now = Date.now();
  for (const [challengeId, pending] of pendingRiderRegistrations) {
    if (pending.expiresAt <= now) {
      pendingRiderRegistrations.delete(challengeId);
    }
  }
}

function registrationOtpHash(challengeId, code) {
  return createHmac("sha256", registrationOtpSecret)
    .update(`${challengeId}:${code}`)
    .digest();
}

function twilioSmsIsConfigured() {
  return Boolean(TWILIO_ACCOUNT_SID && TWILIO_AUTH_TOKEN && TWILIO_MESSAGING_SERVICE_SID);
}

async function sendRegistrationOtp(phone, code) {
  if (!twilioSmsIsConfigured()) {
    throw Object.assign(
      new Error("SMS phone verification is not configured. Contact support before trying again."),
      { status: 503 },
    );
  }
  const endpoint = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(TWILIO_ACCOUNT_SID)}/Messages.json`;
  let response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Basic ${Buffer.from(`${TWILIO_ACCOUNT_SID}:${TWILIO_AUTH_TOKEN}`).toString("base64")}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        To: phone,
        MessagingServiceSid: TWILIO_MESSAGING_SERVICE_SID,
        Body: `Ride Gambia verification code: ${code}. It expires in 5 minutes. Do not share this code.`,
      }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    console.error("Twilio OTP request failed:", error.name || "network error");
    throw Object.assign(new Error("SMS delivery is temporarily unavailable. Try again later."), { status: 502 });
  }
  if (!response.ok) {
    console.error("Twilio rejected the OTP request with status:", response.status);
    throw Object.assign(new Error("SMS delivery failed. Check the number or try again later."), { status: 502 });
  }
}

function validateAccount(body, { creating = false, role = body.role } = {}) {
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const email = normalizeEmail(body.email);
  const phone = typeof body.phone === "string" ? body.phone.trim() : "";
  const emergencyContactName =
    typeof body.emergencyContactName === "string" ? body.emergencyContactName.trim() : "";
  const emergencyContactPhone =
    typeof body.emergencyContactPhone === "string" ? body.emergencyContactPhone.trim() : "";
  const vehicleType = typeof body.vehicleType === "string" ? body.vehicleType.trim() : "";
  const vehicleRegistration =
    typeof body.vehicleRegistration === "string" ? body.vehicleRegistration.trim() : "";
  const driverLicenseNumber =
    typeof body.driverLicenseNumber === "string" ? body.driverLicenseNumber.trim() : "";
  const password = typeof body.password === "string" ? body.password : "";

  if (!["rider", "driver", ...(creating ? [] : ["admin"])].includes(role)) {
    return { error: creating ? "Choose rider or driver for a new account." : "Choose a valid account role." };
  }
  if (name.length < 2 || name.length > 80) {
    return { error: "Enter a name between 2 and 80 characters." };
  }
  if (!isValidEmail(email)) {
    return { error: "Enter a valid email address." };
  }
  if (role !== "admin" && !isValidPhone(phone)) {
    return { error: "Enter a valid Gambian phone number." };
  }
  if (emergencyContactName.length > 80 || emergencyContactPhone.length > 24) {
    return { error: "Emergency contact details are too long." };
  }
  if (Boolean(emergencyContactName) !== Boolean(emergencyContactPhone)) {
    return { error: "Enter both emergency contact name and phone, or leave both blank." };
  }
  if (emergencyContactPhone && !isValidPhone(emergencyContactPhone)) {
    return { error: "Enter a valid emergency contact phone number." };
  }
  if (role === "driver" && (!vehicleType || !vehicleRegistration || !driverLicenseNumber)) {
    return { error: "Driver accounts require vehicle type, registration, and licence number." };
  }
  if (vehicleType.length > 80 || vehicleRegistration.length > 32 || driverLicenseNumber.length > 80) {
    return { error: "Driver details exceed the allowed length." };
  }
  if (creating && (password.length < 12 || password.length > 128)) {
    return { error: "Set an initial password between 12 and 128 characters." };
  }

  return {
    value: {
      role,
      name,
      email,
      phone,
      emergencyContactName,
      emergencyContactPhone,
      vehicleType,
      vehicleRegistration,
      driverLicenseNumber,
      password,
    },
  };
}

async function createUserRecord(values) {
  const password = await hashPassword(values.password);
  return {
    id: randomUUID(),
    role: values.role,
    name: values.name,
    email: values.email,
    phone: values.phone,
    emergencyContactName: values.emergencyContactName || "",
    emergencyContactPhone: values.emergencyContactPhone || "",
    vehicleType: values.vehicleType || "",
    vehicleRegistration: values.vehicleRegistration || "",
    driverLicenseNumber: values.driverLicenseNumber || "",
    driverVerificationStatus: values.role === "driver" ? "not_submitted" : undefined,
    ...password,
    createdAt: new Date().toISOString(),
  };
}

async function saveUsers() {
  const snapshot = JSON.stringify(users, null, 2);
  userSaveQueue = userSaveQueue.catch(() => {}).then(async () => {
    await fs.mkdir(path.dirname(USERS_FILE), { recursive: true, mode: 0o700 });
    const temporaryFile = `${USERS_FILE}.tmp`;
    await fs.writeFile(temporaryFile, `${snapshot}\n`, { mode: 0o600 });
    await fs.rename(temporaryFile, USERS_FILE);
  });
  return userSaveQueue;
}

function configuredForWave() {
  return Boolean(
    WAVE_API_KEY &&
      WAVE_CURRENCY === DEFAULT_CURRENCY &&
      APP_BASE_URL.startsWith("https://"),
  );
}

function configuredForEmail() {
  return Boolean(GMAIL_USER && GMAIL_APP_PASSWORD && BOOKING_NOTIFICATION_EMAIL);
}

async function sendDriverBookingEmail(booking) {
  const transporter = nodemailer.createTransport({
    service: "gmail",
    auth: {
      user: GMAIL_USER,
      pass: GMAIL_APP_PASSWORD,
    },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
  });
  const formatLocation = (label, location) =>
    `${label}: ${location.lat.toFixed(5)}, ${location.lng.toFixed(5)}`;
  const pickupTime = booking.scheduledAt
    ? new Intl.DateTimeFormat("en-GM", {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: "Africa/Banjul",
      }).format(new Date(booking.scheduledAt))
    : "As soon as possible";
  const message = [
    "A new ride booking has been submitted to Ride Gambia.",
    "",
    `Booking reference: ${booking.id}`,
    `Passenger: ${booking.name}`,
    `Phone: ${booking.phone}`,
    `Pickup: ${booking.pickup}`,
    formatLocation("Pickup coordinates", booking.pickupLocation),
    `Destination: ${booking.destination}`,
    formatLocation("Destination coordinates", booking.destinationLocation),
    `Pickup time: ${pickupTime}`,
    `Ride: ${booking.rideName}`,
    `Passengers: ${booking.passengers}`,
    `Mapped distance: ${booking.estimatedKm.toFixed(1)} km`,
    `Estimated fare: ${booking.currency} ${booking.estimatedFare}`,
    `Payment method: ${booking.paymentMethod}`,
    "",
    "The fare is an estimate; confirm the actual kilometres at trip closeout.",
    "Nearby eligible drivers receive sequential offers while their driver portal is open. Online payment is not active unless a Wave merchant account is configured.",
  ].join("\n");
  const result = await transporter.sendMail({
    from: `"Ride Gambia" <${GMAIL_USER}>`,
    to: BOOKING_NOTIFICATION_EMAIL,
    subject: `New ride booking · ${booking.id}`,
    text: message,
  });

  if (!result.accepted.includes(BOOKING_NOTIFICATION_EMAIL)) {
    throw new Error("Gmail did not accept the configured notification recipient.");
  }
}

function splitFare(fare) {
  const driverShare = (fare * DRIVER_SHARE_PERCENT) / 100;
  return {
    driverShare,
    adminShare: fare - driverShare,
  };
}

function getWaveSignature(body) {
  if (!WAVE_SIGNING_SECRET) {
    return null;
  }
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHmac("sha256", WAVE_SIGNING_SECRET)
    .update(`${timestamp}${body}`)
    .digest("hex");
  return `t=${timestamp},v1=${signature}`;
}

function isCoordinate(value) {
  return (
    value &&
    Number.isFinite(value.lat) &&
    Number.isFinite(value.lng) &&
    value.lat >= -90 &&
    value.lat <= 90 &&
    value.lng >= -180 &&
    value.lng <= 180
  );
}

function distanceKm(a, b) {
  const radians = (degrees) => (degrees * Math.PI) / 180;
  const latDelta = radians(b.lat - a.lat);
  const lngDelta = radians(b.lng - a.lng);
  const haversine =
    Math.sin(latDelta / 2) ** 2 +
    Math.cos(radians(a.lat)) *
      Math.cos(radians(b.lat)) *
      Math.sin(lngDelta / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine));
}

const DRIVER_LOCATION_MAX_AGE_MS = 2 * 60 * 1000;
const RIDER_LOCATION_MAX_AGE_MS = 2 * 60 * 1000;
const DRIVER_OFFER_TTL_MS = 30 * 1000;
const DRIVER_DISPATCH_RADIUS_KM = 20;
const RIDER_LOCATION_ACTIVE_STATUSES = new Set([
  "assigned",
  "accepted",
  "arrived_pickup",
  "in_progress",
]);

function isRecentDriverLocation(driver) {
  return (
    driver?.role === "driver" &&
    driver.driverVerificationStatus === "approved" &&
    driver.isOnline === true &&
    isCoordinate(driver.currentLocation) &&
    Date.now() - new Date(driver.locationUpdatedAt || 0).getTime() <= DRIVER_LOCATION_MAX_AGE_MS
  );
}

function driverIsAvailable(driver) {
  return Boolean(
    driver &&
    driver.role === "driver" &&
    driver.driverVerificationStatus === "approved" &&
    driver.isOnline === true &&
    isRecentDriverLocation(driver),
  );
}

function recentRiderLocation(booking) {
  if (
    !booking?.driverAccountId ||
    !RIDER_LOCATION_ACTIVE_STATUSES.has(booking.status)
  ) {
    return null;
  }
  const location = riderLocations.get(booking.id);
  if (!location) return null;
  if (location.driverAccountId !== booking.driverAccountId) {
    riderLocations.delete(booking.id);
    return null;
  }
  const age = Date.now() - new Date(location.updatedAt).getTime();
  if (age >= 0 && age <= RIDER_LOCATION_MAX_AGE_MS) return location;
  riderLocations.delete(booking.id);
  return null;
}

function driverHasActiveTrip(driverId, exceptBookingId) {
  return bookings.some((booking) =>
    booking.id !== exceptBookingId &&
    booking.driverAccountId === driverId &&
    booking.status !== "completed" &&
    booking.status !== "cancelled",
  );
}

function offerNextDriver(booking) {
  const excluded = new Set(booking.declinedDriverIds || []);
  const driver = users
    .filter((user) =>
      user.role === "driver" &&
      driverIsAvailable(user) &&
      !excluded.has(user.id) &&
      !driverHasActiveTrip(user.id, booking.id) &&
      !bookings.some((other) =>
        other.id !== booking.id &&
        other.status === "offered" &&
        other.offerToDriverId === user.id,
      ),
    )
    .map((user) => ({
      user,
      distanceKm: distanceKm(booking.pickupLocation, user.currentLocation),
    }))
    .filter((candidate) => candidate.distanceKm <= DRIVER_DISPATCH_RADIUS_KM)
    .sort((a, b) => a.distanceKm - b.distanceKm)[0];

  if (!driver) {
    booking.status = "pending_dispatch";
    booking.offerToDriverId = null;
    booking.offerExpiresAt = null;
    return false;
  }

  booking.status = "offered";
  booking.offerToDriverId = driver.user.id;
  booking.offerExpiresAt = new Date(Date.now() + DRIVER_OFFER_TTL_MS).toISOString();
  booking.offerDistanceKm = Math.round(driver.distanceKm * 10) / 10;
  return true;
}

async function refreshDriverDispatch() {
  let changed = false;
  for (const booking of bookings) {
    const expiredOffer = booking.status === "offered" &&
      new Date(booking.offerExpiresAt || 0).getTime() <= Date.now();
    const unavailableOfferDriver = booking.status === "offered" &&
      !driverIsAvailable(users.find((user) => user.id === booking.offerToDriverId));
    if (booking.status === "offered" && (expiredOffer || unavailableOfferDriver)) {
      if (expiredOffer) {
        booking.declinedDriverIds = [
          ...new Set([...(booking.declinedDriverIds || []), booking.offerToDriverId].filter(Boolean)),
        ];
      }
      booking.status = "pending_dispatch";
      booking.offerToDriverId = null;
      booking.offerExpiresAt = null;
      changed = true;
    }
    if (
      booking.status === "pending_dispatch" &&
      (!booking.scheduledAt || new Date(booking.scheduledAt).getTime() <= Date.now() + 10 * 60 * 1000)
    ) {
      changed = offerNextDriver(booking) || changed;
    }
  }
  if (changed) {
    await saveBookings();
  }
}

function publicBooking(booking) {
  return {
    id: booking.id,
    status: booking.status,
    paymentMethod: booking.paymentMethod,
    paymentStatus: booking.paymentStatus,
    ride: booking.ride,
    rideName: booking.rideName,
    passengers: booking.passengers,
    ratePerKm: booking.ratePerKm,
    estimatedKm: booking.estimatedKm,
    actualKm: booking.actualKm,
    estimatedFare: booking.estimatedFare,
    finalFare: booking.finalFare,
    discount: booking.discount,
    fare: booking.finalFare ?? booking.estimatedFare,
    currency: booking.currency,
    driverMatch: booking.driverMatch
      ? {
          mode: booking.driverMatch.mode,
          label: booking.driverMatch.label,
          distanceKm: booking.driverMatch.distanceKm,
        }
      : null,
    createdAt: booking.createdAt,
  };
}

async function saveBookings() {
  const snapshot = JSON.stringify(bookings, null, 2);
  saveQueue = saveQueue.catch(() => {}).then(async () => {
    await fs.mkdir(path.dirname(BOOKINGS_FILE), { recursive: true, mode: 0o700 });
    const temporaryFile = `${BOOKINGS_FILE}.tmp`;
    await fs.writeFile(temporaryFile, snapshot, { mode: 0o600 });
    await fs.rename(temporaryFile, BOOKINGS_FILE);
  });
  return saveQueue;
}

function readRequestBody(request, maximumBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const contentLength = Number(request.headers["content-length"] || 0);
    if (contentLength > maximumBytes) {
      reject(Object.assign(new Error("Request body is too large."), { status: 413 }));
      return;
    }

    const chunks = [];
    let size = 0;
    let tooLarge = false;

    request.on("data", (chunk) => {
      size += chunk.length;
      if (size > maximumBytes) {
        tooLarge = true;
        return;
      }
      chunks.push(chunk);
    });

    request.on("end", () => {
      if (tooLarge) {
        reject(Object.assign(new Error("Request body is too large."), { status: 413 }));
        return;
      }

      try {
        const body = Buffer.concat(chunks).toString("utf8");
        resolve(body ? JSON.parse(body) : {});
      } catch {
        reject(Object.assign(new Error("Request body must be valid JSON."), { status: 400 }));
      }
    });

    request.on("error", reject);
  });
}

function validateBooking(body) {
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const phone = typeof body.phone === "string" ? body.phone.trim() : "";
  const pickup = typeof body.pickup === "string" ? body.pickup.trim() : "";
  const destination = typeof body.destination === "string" ? body.destination.trim() : "";
  const phoneDigits = phone.replace(/\D/g, "");
  const localPhoneDigits = phoneDigits.startsWith("220")
    ? phoneDigits.slice(3)
    : phoneDigits;

  if (name.length < 2 || name.length > 80) {
    return { error: "Enter a name between 2 and 80 characters." };
  }
  if (localPhoneDigits.length < 7 || localPhoneDigits.length > 9) {
    return { error: "Enter a valid Gambian phone number." };
  }
  if (pickup.length < 3 || pickup.length > 160 || destination.length < 3 || destination.length > 160) {
    return { error: "Enter a pickup and destination between 3 and 160 characters." };
  }
  if (!isCoordinate(body.pickupLocation) || !isCoordinate(body.destinationLocation)) {
    return { error: "Choose valid pickup and destination points on the map." };
  }

  const ride = rideTypes[body.ride];
  if (!ride) {
    return { error: "Choose a valid ride type." };
  }

  const passengers = Number(body.passengers);
  if (!Number.isInteger(passengers) || passengers < 1 || passengers > ride.capacity) {
    return { error: `This ride supports between 1 and ${ride.capacity} passengers.` };
  }
  const estimatedKm = Number(body.estimatedKm);
  if (!Number.isFinite(estimatedKm) || estimatedKm <= 0 || estimatedKm > 1000) {
    return { error: "A valid mapped route distance is required to estimate the fare." };
  }
  const roundedEstimatedKm = Math.round(estimatedKm * 10) / 10;

  if (!["cash", "wave"].includes(body.paymentMethod)) {
    return { error: "Choose cash or Wave Mobile Money." };
  }

  let scheduledAt = null;
  if (body.scheduledAt) {
    const parsedDate = new Date(body.scheduledAt);
    if (!Number.isFinite(parsedDate.getTime()) || parsedDate <= new Date()) {
      return { error: "Choose a pickup time in the future." };
    }
    scheduledAt = parsedDate.toISOString();
  }

  const promoCode =
    typeof body.promoCode === "string" ? body.promoCode.trim().toUpperCase() : "";
  const discount = promoCode === "RIDE30" ? 30 : 0;
  const estimatedFare = Math.max(
    0,
    Math.round(roundedEstimatedKm * ride.ratePerKm) - discount,
  );
  const estimatedShares = splitFare(estimatedFare);

  return {
    value: {
      id: randomUUID(),
      name,
      phone,
      pickup,
      destination,
      pickupLocation: body.pickupLocation,
      destinationLocation: body.destinationLocation,
      ride: body.ride,
      rideName: ride.name,
      passengers,
      paymentMethod: body.paymentMethod,
      paymentStatus: body.paymentMethod === "cash" ? "pay_driver" : "not_started",
      status: "pending_dispatch",
      ratePerKm: ride.ratePerKm,
      estimatedKm: roundedEstimatedKm,
      actualKm: null,
      estimatedFare,
      estimatedDriverShare: estimatedShares.driverShare,
      estimatedAdminShare: estimatedShares.adminShare,
      finalFare: null,
      driverShare: null,
      adminShare: null,
      discount,
      currency: DEFAULT_CURRENCY,
      scheduledAt,
      driverMatch: null,
      createdAt: new Date().toISOString(),
      waveSessionId: null,
    },
  };
}

async function createWaveCheckout(booking) {
  if (!WAVE_API_KEY) {
    throw Object.assign(new Error("Wave checkout is not configured; no payment was taken."), {
      status: 503,
    });
  }
  if (WAVE_CURRENCY !== DEFAULT_CURRENCY) {
    throw Object.assign(
      new Error("Set WAVE_CURRENCY=GMD after confirming your Wave merchant wallet supports GMD."),
      { status: 503 },
    );
  }
  if (!APP_BASE_URL.startsWith("https://")) {
    throw Object.assign(new Error("Wave checkout requires an HTTPS APP_BASE_URL."), {
      status: 503,
    });
  }

  const safeBaseUrl = APP_BASE_URL.replace(/\/+$/, "");
  const callback = `${safeBaseUrl}/?booking=${encodeURIComponent(booking.id)}`;
  const body = JSON.stringify({
    amount: String(booking.finalFare),
    currency: DEFAULT_CURRENCY,
    client_reference: booking.id,
    success_url: `${callback}&payment=success`,
    error_url: `${callback}&payment=failed`,
  });
  const headers = {
    Authorization: `Bearer ${WAVE_API_KEY}`,
    "Content-Type": "application/json",
  };
  const signature = getWaveSignature(body);
  if (signature) {
    headers["Wave-Signature"] = signature;
  }

  const response = await fetch("https://api.wave.com/v1/checkout/sessions", {
    method: "POST",
    headers,
    body,
    signal: AbortSignal.timeout(10_000),
  });

  if (!response.ok) {
    throw new Error(
      `Wave could not create a checkout session (HTTP ${response.status}). Verify your merchant account and GMD support.`,
    );
  }

  const checkout = await response.json();
  const checkoutUrl = new URL(checkout.wave_launch_url);
  if (checkoutUrl.protocol !== "https:" || checkoutUrl.hostname !== "pay.wave.com") {
    throw new Error("Wave returned an unexpected checkout URL.");
  }

  booking.waveSessionId = checkout.id;
  booking.paymentStatus = "pending";
  await saveBookings();
  return checkoutUrl.toString();
}

async function refreshWavePayment(booking) {
  if (!booking.waveSessionId || !WAVE_API_KEY) {
    return;
  }

  const headers = { Authorization: `Bearer ${WAVE_API_KEY}` };
  const signature = getWaveSignature("");
  if (signature) {
    headers["Wave-Signature"] = signature;
  }
  const response = await fetch(
    `https://api.wave.com/v1/checkout/sessions/${encodeURIComponent(booking.waveSessionId)}`,
    {
      headers,
      signal: AbortSignal.timeout(8000),
    },
  );
  if (!response.ok) {
    throw new Error(`Wave payment status could not be checked (HTTP ${response.status}).`);
  }

  const checkout = await response.json();
  if (checkout.currency !== DEFAULT_CURRENCY) {
    throw new Error("Wave returned a checkout in an unexpected currency.");
  }
  booking.paymentStatus = checkout.payment_status || booking.paymentStatus;
  if (booking.paymentStatus === "succeeded") {
    booking.status = "payment_confirmed";
  }
  await saveBookings();
}

function setCommonHeaders(response) {
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  response.setHeader("X-Frame-Options", "DENY");
}

async function handleRequest(request, response) {
  setCommonHeaders(response);
  const requestUrl = new URL(request.url, `http://${request.headers.host || "localhost"}`);
  const pathname = requestUrl.pathname;

  if (request.method === "GET" && pathname === "/api/health") {
    sendJson(response, 200, {
      mode: "demo",
      currency: DEFAULT_CURRENCY,
      ratePerKm: RATE_PER_KM,
      mapProvider: "OpenStreetMap",
      waveConfigured: configuredForWave(),
      driverMatching: "nearest-first-sequential-within-20km",
      emailNotifications: configuredForEmail(),
    });
    return;
  }

  if (request.method === "GET" && pathname === "/api/auth/me") {
    const user = getAuthenticatedUser(request);
    if (!user) {
      sendError(response, 401, "Sign in to continue.");
      return;
    }
    sendJson(response, 200, { user: publicUser(user) });
    return;
  }

  if (request.method === "POST" && pathname === "/api/auth/login") {
    if (!isSameOrigin(request)) {
      sendError(response, 403, "Sign-in request origin was rejected.");
      return;
    }
    const ip = request.socket.remoteAddress || "unknown";
    if (loginIsLimited(ip)) {
      sendError(response, 429, "Too many sign-in attempts. Wait 15 minutes and try again.");
      return;
    }
    let body;
    try {
      body = await readRequestBody(request);
    } catch (error) {
      sendError(response, error.status || 400, error.message);
      return;
    }
    const email = normalizeEmail(body.email);
    const password = typeof body.password === "string" ? body.password : "";
    const user = users.find((candidate) => candidate.email === email);
    const passwordMatches = await verifyPassword(password, user);
    if (!user || !passwordMatches) {
      recordLoginFailure(ip);
      sendError(response, 401, "Email or password is incorrect.");
      return;
    }
    loginAttempts.delete(ip);
    createSession(request, response, user);
    sendJson(response, 200, { user: publicUser(user) });
    return;
  }

  if (request.method === "POST" && pathname === "/api/auth/register") {
    if (!isSameOrigin(request)) {
      sendError(response, 403, "Registration request origin was rejected.");
      return;
    }
    sendError(response, 410, "Phone verification is required before a rider account can be created.");
    return;
  }

  if (request.method === "POST" && pathname === "/api/auth/register/start") {
    if (!isSameOrigin(request)) {
      sendError(response, 403, "Registration request origin was rejected.");
      return;
    }
    if (!twilioSmsIsConfigured()) {
      sendError(response, 503, "SMS phone verification is not configured. Contact support before trying again.");
      return;
    }
    const ip = request.socket.remoteAddress || "unknown";
    let body;
    try {
      body = await readRequestBody(request);
    } catch (error) {
      sendError(response, error.status || 400, error.message);
      return;
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      sendError(response, 400, "Registration details must be sent as an object.");
      return;
    }
    const validation = validateAccount({ ...body, role: "rider" }, { creating: true, role: "rider" });
    if (validation.error) {
      sendError(response, 422, validation.error);
      return;
    }
    if (users.some((candidate) => candidate.email === validation.value.email)) {
      sendError(response, 409, "An account already uses that email address.");
      return;
    }
    const phone = normalizeGambianPhone(validation.value.phone);
    if (registrationOtpIsRateLimited(ip, phone)) {
      sendError(response, 429, "Too many verification requests. Try again later.");
      return;
    }
    prunePendingRiderRegistrations();
    if (pendingRiderRegistrations.size >= MAX_PENDING_RIDER_REGISTRATIONS) {
      sendError(response, 503, "Phone verification is busy. Try again shortly.");
      return;
    }
    const user = await createUserRecord({ ...validation.value, phone });
    const challengeId = randomBytes(24).toString("base64url");
    const code = String(randomInt(10_000, 100_000));
    try {
      await sendRegistrationOtp(phone, code);
    } catch (error) {
      sendError(response, error.status || 502, error.message);
      return;
    }
    for (const [previousId, pending] of pendingRiderRegistrations) {
      if (pending.user.phone === phone || pending.user.email === user.email) {
        pendingRiderRegistrations.delete(previousId);
      }
    }
    pendingRiderRegistrations.set(challengeId, {
      user,
      codeHash: registrationOtpHash(challengeId, code),
      attempts: 0,
      expiresAt: Date.now() + REGISTRATION_OTP_TTL_MS,
    });
    sendJson(response, 200, {
      challengeId,
      phone: maskPhoneNumber(phone),
      expiresInSeconds: REGISTRATION_OTP_TTL_MS / 1000,
    });
    return;
  }

  if (request.method === "POST" && pathname === "/api/auth/register/verify") {
    if (!isSameOrigin(request)) {
      sendError(response, 403, "Registration verification origin was rejected.");
      return;
    }
    let body;
    try {
      body = await readRequestBody(request);
    } catch (error) {
      sendError(response, error.status || 400, error.message);
      return;
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      sendError(response, 400, "Verification details must be sent as an object.");
      return;
    }
    const challengeId = typeof body.challengeId === "string" ? body.challengeId : "";
    const code = typeof body.code === "string" ? body.code.trim() : "";
    const pending = pendingRiderRegistrations.get(challengeId);
    if (!pending) {
      sendError(response, 410, "This verification request expired. Request a new code.");
      return;
    }
    if (pending.expiresAt <= Date.now()) {
      pendingRiderRegistrations.delete(challengeId);
      sendError(response, 410, "This verification code expired. Request a new code.");
      return;
    }
    if (pending.attempts >= REGISTRATION_OTP_MAX_ATTEMPTS) {
      pendingRiderRegistrations.delete(challengeId);
      sendError(response, 429, "Too many incorrect codes. Request a new verification code.");
      return;
    }
    pending.attempts += 1;
    const submittedHash = registrationOtpHash(challengeId, code);
    if (!/^\d{5}$/.test(code) || !timingSafeEqual(pending.codeHash, submittedHash)) {
      if (pending.attempts >= REGISTRATION_OTP_MAX_ATTEMPTS) {
        pendingRiderRegistrations.delete(challengeId);
        sendError(response, 429, "Too many incorrect codes. Request a new verification code.");
      } else {
        sendError(response, 422, "That verification code is incorrect.");
      }
      return;
    }
    if (users.some((candidate) => candidate.email === pending.user.email)) {
      pendingRiderRegistrations.delete(challengeId);
      sendError(response, 409, "An account already uses that email address.");
      return;
    }
    users.push(pending.user);
    try {
      await saveUsers();
    } catch (error) {
      users = users.filter((candidate) => candidate.id !== pending.user.id);
      console.error("Verified rider account storage failed:", error.message);
      sendError(response, 500, "Your verified account could not be created.");
      return;
    }
    pendingRiderRegistrations.delete(challengeId);
    createSession(request, response, pending.user);
    sendJson(response, 201, { user: publicUser(pending.user) });
    return;
  }

  if (request.method === "POST" && pathname === "/api/auth/logout") {
    if (!isSameOrigin(request)) {
      sendError(response, 403, "Sign-out request origin was rejected.");
      return;
    }
    clearSession(request, response);
    sendJson(response, 200, { signedOut: true });
    return;
  }

  if (request.method === "GET" && pathname === "/api/account/bookings") {
    const user = getAuthenticatedUser(request);
    if (!user) {
      sendError(response, 401, "Sign in to view bookings.");
      return;
    }
    const accountBookings = bookings
      .filter((booking) =>
        user.role === "rider"
          ? booking.customerAccountId === user.id
          : user.role === "driver"
            ? booking.driverAccountId === user.id
            : false,
      )
      .map((booking) => accountBookingView(booking, user));
    sendJson(response, 200, { bookings: accountBookings });
    return;
  }

  const riderLocationMatch = pathname.match(
    /^\/api\/account\/bookings\/([0-9a-f-]{36})\/location$/i,
  );
  if (request.method === "POST" && riderLocationMatch) {
    if (!isSameOrigin(request)) {
      sendError(response, 403, "Location sharing request origin was rejected.");
      return;
    }
    const rider = getAuthenticatedUser(request);
    if (!rider || rider.role !== "rider") {
      sendError(response, rider ? 403 : 401, "Rider access is required.");
      return;
    }
    let body;
    try {
      body = await readRequestBody(request);
    } catch (error) {
      sendError(response, error.status || 400, error.message);
      return;
    }
    if (!body || typeof body !== "object" || Array.isArray(body) || typeof body.sharing !== "boolean") {
      sendError(response, 422, "Choose whether live location sharing is on or off.");
      return;
    }
    const booking = bookings.find((candidate) =>
      candidate.id === riderLocationMatch[1] && candidate.customerAccountId === rider.id,
    );
    if (!booking) {
      sendError(response, 404, "Booking not found.");
      return;
    }
    if (!body.sharing) {
      riderLocations.delete(booking.id);
      sendJson(response, 200, { sharing: false });
      return;
    }
    if (!booking.driverAccountId || !RIDER_LOCATION_ACTIVE_STATUSES.has(booking.status)) {
      sendError(response, 409, "Live sharing is available after a driver is assigned to your booking.");
      return;
    }
    const location = body.location;
    if (
      !location ||
      typeof location !== "object" ||
      Array.isArray(location) ||
      !isCoordinate(location) ||
      !Number.isFinite(location.accuracy) ||
      location.accuracy < 0 ||
      location.accuracy > 10_000
    ) {
      sendError(response, 422, "A valid current GPS location and accuracy are required.");
      return;
    }
    const previousLocation = riderLocations.get(booking.id);
    const previousUpdatedAt = new Date(previousLocation?.updatedAt || 0).getTime();
    if (Date.now() - previousUpdatedAt < 5_000) {
      sendError(response, 429, "Location updates are arriving too quickly. Try again shortly.");
      return;
    }
    const updatedAt = new Date().toISOString();
    riderLocations.set(booking.id, {
      lat: location.lat,
      lng: location.lng,
      accuracy: location.accuracy,
      updatedAt,
      driverAccountId: booking.driverAccountId,
    });
    sendJson(response, 200, { sharing: true, updatedAt });
    return;
  }

  const confirmTripMatch = pathname.match(/^\/api\/account\/bookings\/([0-9a-f-]+)\/confirm$/i);
  if (request.method === "POST" && confirmTripMatch) {
    if (!isSameOrigin(request)) {
      sendError(response, 403, "Trip confirmation origin was rejected.");
      return;
    }
    const rider = getAuthenticatedUser(request);
    if (!rider || rider.role !== "rider") {
      sendError(response, rider ? 403 : 401, "Rider access is required.");
      return;
    }
    const booking = bookings.find((candidate) =>
      candidate.id === confirmTripMatch[1] && candidate.customerAccountId === rider.id,
    );
    if (!booking) {
      sendError(response, 404, "Booking not found.");
      return;
    }
    if (booking.status !== "awaiting_rider_confirmation") {
      sendError(response, 409, "This trip is not waiting for your confirmation.");
      return;
    }
    const previousState = {
      status: booking.status,
      completedAt: booking.completedAt,
      riderConfirmedAt: booking.riderConfirmedAt,
      paymentStatus: booking.paymentStatus,
    };
    booking.status = "completed";
    booking.completedAt = new Date().toISOString();
    booking.riderConfirmedAt = booking.completedAt;
    booking.paymentStatus = booking.paymentMethod === "cash" ? "pay_driver" : "not_started";
    try {
      await saveBookings();
    } catch (error) {
      Object.assign(booking, previousState);
      console.error("Rider trip confirmation storage failed:", error.message);
      sendError(response, 500, "Your trip confirmation could not be saved.");
      return;
    }
    riderLocations.delete(booking.id);
    sendJson(response, 200, { booking: accountBookingView(booking, rider) });
    return;
  }

  if (request.method === "POST" && pathname === "/api/driver/verification") {
    if (!isSameOrigin(request)) {
      sendError(response, 403, "Verification submission origin was rejected.");
      return;
    }
    const driver = getAuthenticatedUser(request);
    if (!driver || driver.role !== "driver") {
      sendError(response, driver ? 403 : 401, "Driver access is required.");
      return;
    }
    if (driver.driverVerificationStatus === "pending_review") {
      sendError(response, 409, "Your driver photos are already awaiting admin review.");
      return;
    }
    if (driver.driverVerificationStatus === "approved") {
      sendError(response, 409, "Your driver profile is already approved.");
      return;
    }

    let body;
    try {
      body = await readRequestBody(request, MAX_DRIVER_VERIFICATION_BODY_BYTES);
    } catch (error) {
      sendError(response, error.status || 400, error.message);
      return;
    }
    if (body.consent !== true) {
      sendError(response, 422, "Consent is required before submitting driver photos.");
      return;
    }
    const profilePhoto = decodeDriverImage(body.profilePhoto, "Profile photo");
    const selfieCapture = decodeDriverImage(body.selfieCapture, "Live selfie");
    if (profilePhoto.error || selfieCapture.error) {
      sendError(response, 422, profilePhoto.error || selfieCapture.error);
      return;
    }
    if (driverVerificationOperations.has(driver.id)) {
      sendError(response, 409, "A driver photo verification update is already in progress.");
      return;
    }
    driverVerificationOperations.add(driver.id);

    const previousImages = {};
    const previousVerification = {
      driverVerificationStatus: driver.driverVerificationStatus,
      driverVerificationConsentAt: driver.driverVerificationConsentAt,
      driverVerificationSubmittedAt: driver.driverVerificationSubmittedAt,
      driverVerificationReviewedAt: driver.driverVerificationReviewedAt,
      driverVerificationReviewedBy: driver.driverVerificationReviewedBy,
      driverVerificationReviewNote: driver.driverVerificationReviewNote,
    };
    try {
      previousImages.profile = await readDriverVerificationImage(driver.id, "profile");
      previousImages.capture = await readDriverVerificationImage(driver.id, "capture");
      await writeDriverVerificationImage(driver.id, "profile", profilePhoto.value);
      await writeDriverVerificationImage(driver.id, "capture", selfieCapture.value);
      const submittedAt = new Date().toISOString();
      driver.driverVerificationStatus = "pending_review";
      driver.driverVerificationConsentAt = submittedAt;
      driver.driverVerificationSubmittedAt = submittedAt;
      driver.driverVerificationReviewedAt = null;
      driver.driverVerificationReviewedBy = null;
      driver.driverVerificationReviewNote = "";
      await saveUsers();
    } catch (error) {
      Object.assign(driver, previousVerification);
      try {
        if (previousImages.profile) {
          await writeDriverVerificationImage(driver.id, "profile", previousImages.profile);
        } else {
          await removeDriverVerificationImage(driver.id, "profile");
        }
        if (previousImages.capture) {
          await writeDriverVerificationImage(driver.id, "capture", previousImages.capture);
        } else {
          await removeDriverVerificationImage(driver.id, "capture");
        }
      } catch (rollbackError) {
        console.error("Driver verification rollback failed:", rollbackError.message);
      }
      driverVerificationOperations.delete(driver.id);
      console.error("Driver verification submission failed:", error.message);
      sendError(response, 500, "Your verification photos could not be saved.");
      return;
    }
    driverVerificationOperations.delete(driver.id);
    sendJson(response, 201, { user: publicUser(driver) });
    return;
  }

  if (request.method === "POST" && pathname === "/api/driver/location") {
    if (!isSameOrigin(request)) {
      sendError(response, 403, "Location update origin was rejected.");
      return;
    }
    const driver = getAuthenticatedUser(request);
    if (!driver || driver.role !== "driver") {
      sendError(response, driver ? 403 : 401, "Driver access is required.");
      return;
    }
    if (driver.driverVerificationStatus !== "approved") {
      sendError(response, 403, "Admin approval of your driver photos is required before sharing your location.");
      return;
    }
    if (driver.isOnline !== true) {
      sendError(response, 409, "Go online in your driver portal before sharing your location.");
      return;
    }
    let body;
    try {
      body = await readRequestBody(request);
    } catch (error) {
      sendError(response, error.status || 400, error.message);
      return;
    }
    if (!isCoordinate(body.location)) {
      sendError(response, 422, "Send a valid current location.");
      return;
    }
    const previousLocation = driver.currentLocation;
    const previousUpdatedAt = driver.locationUpdatedAt;
    const previousAccuracy = driver.currentLocationAccuracy;
    driver.currentLocation = {
      lat: Number(body.location.lat),
      lng: Number(body.location.lng),
    };
    const accuracy = Number(body.location.accuracy);
    driver.currentLocationAccuracy = Number.isFinite(accuracy) && accuracy > 0
      ? Math.min(accuracy, 10000)
      : null;
    driver.locationUpdatedAt = new Date().toISOString();
    try {
      await saveUsers();
      await refreshDriverDispatch();
    } catch (error) {
      driver.currentLocation = previousLocation;
      driver.locationUpdatedAt = previousUpdatedAt;
      driver.currentLocationAccuracy = previousAccuracy;
      console.error("Driver location storage failed:", error.message);
      sendError(response, 500, "Your location update could not be saved.");
      return;
    }
    sendJson(response, 200, { updatedAt: driver.locationUpdatedAt });
    return;
  }

  if (request.method === "POST" && pathname === "/api/driver/availability") {
    if (!isSameOrigin(request)) {
      sendError(response, 403, "Availability update origin was rejected.");
      return;
    }
    const driver = getAuthenticatedUser(request);
    if (!driver || driver.role !== "driver") {
      sendError(response, driver ? 403 : 401, "Driver access is required.");
      return;
    }
    if (driver.driverVerificationStatus !== "approved") {
      sendError(response, 403, "Admin approval of your driver photos is required before going online.");
      return;
    }
    let body;
    try {
      body = await readRequestBody(request);
    } catch (error) {
      sendError(response, error.status || 400, error.message);
      return;
    }
    if (typeof body.online !== "boolean") {
      sendError(response, 422, "Choose whether you want to go online or offline.");
      return;
    }
    if (body.online && !isCoordinate(body.location)) {
      sendError(response, 422, "A valid current location is required to go online.");
      return;
    }
    if (!body.online && driverHasActiveTrip(driver.id)) {
      sendError(response, 409, "Finish your active trip before going offline so the rider can keep seeing your location.");
      return;
    }

    const previousAvailability = {
      isOnline: driver.isOnline,
      currentLocation: driver.currentLocation,
      currentLocationAccuracy: driver.currentLocationAccuracy,
      locationUpdatedAt: driver.locationUpdatedAt,
    };
    driver.isOnline = body.online;
    if (body.online) {
      driver.currentLocation = {
        lat: Number(body.location.lat),
        lng: Number(body.location.lng),
      };
      const accuracy = Number(body.location.accuracy);
      driver.currentLocationAccuracy = Number.isFinite(accuracy) && accuracy > 0
        ? Math.min(accuracy, 10000)
        : null;
      driver.locationUpdatedAt = new Date().toISOString();
    } else {
      driver.currentLocation = null;
      driver.currentLocationAccuracy = null;
      driver.locationUpdatedAt = null;
    }

    try {
      await saveUsers();
      await refreshDriverDispatch();
    } catch (error) {
      Object.assign(driver, previousAvailability);
      try {
        await saveUsers();
      } catch (rollbackError) {
        console.error("Driver availability rollback failed:", rollbackError.message);
      }
      console.error("Driver availability update failed:", error.message);
      sendError(response, 500, "Your availability could not be saved.");
      return;
    }
    sendJson(response, 200, {
      isOnline: driverIsAvailable(driver),
      locationUpdatedAt: driver.locationUpdatedAt || null,
    });
    return;
  }

  if (request.method === "GET" && pathname === "/api/driver/offers") {
    const driver = getAuthenticatedUser(request);
    if (!driver || driver.role !== "driver") {
      sendError(response, driver ? 403 : 401, "Driver access is required.");
      return;
    }
    if (driver.driverVerificationStatus !== "approved") {
      sendError(response, 403, "Admin approval of your driver photos is required before receiving offers.");
      return;
    }
    await refreshDriverDispatch();
    const offers = driverIsAvailable(driver) ? bookings
      .filter((booking) => booking.status === "offered" && booking.offerToDriverId === driver.id)
      .map((booking) => ({
        id: booking.id,
        pickup: booking.pickup,
        destination: booking.destination,
        pickupLocation: booking.pickupLocation,
        destinationLocation: booking.destinationLocation,
        rideName: booking.rideName,
        passengers: booking.passengers,
        estimatedKm: booking.estimatedKm,
        estimatedFare: booking.estimatedFare,
        currency: booking.currency,
        distanceKm: booking.offerDistanceKm,
        expiresAt: booking.offerExpiresAt,
      })) : [];
    sendJson(response, 200, { offers });
    return;
  }

  const offerResponseMatch = pathname.match(/^\/api\/driver\/offers\/([0-9a-f-]+)\/respond$/i);
  if (request.method === "POST" && offerResponseMatch) {
    if (!isSameOrigin(request)) {
      sendError(response, 403, "Offer response origin was rejected.");
      return;
    }
    const driver = getAuthenticatedUser(request);
    if (!driver || driver.role !== "driver") {
      sendError(response, driver ? 403 : 401, "Driver access is required.");
      return;
    }
    if (driver.driverVerificationStatus !== "approved") {
      sendError(response, 403, "Admin approval of your driver photos is required before accepting offers.");
      return;
    }
    if (!driverIsAvailable(driver)) {
      sendError(response, 409, "Go online and share your current location before responding to an offer.");
      return;
    }
    let body;
    try {
      body = await readRequestBody(request);
    } catch (error) {
      sendError(response, error.status || 400, error.message);
      return;
    }
    if (!["accept", "decline"].includes(body.action)) {
      sendError(response, 422, "Choose accept or decline.");
      return;
    }
    const booking = bookings.find((candidate) =>
      candidate.id === offerResponseMatch[1] &&
      candidate.status === "offered" &&
      candidate.offerToDriverId === driver.id,
    );
    if (!booking || new Date(booking.offerExpiresAt || 0).getTime() <= Date.now()) {
      await refreshDriverDispatch();
      sendError(response, 409, "This driver offer has expired or was already handled.");
      return;
    }
    const previousState = { ...booking };
    if (body.action === "accept") {
      booking.status = "accepted";
      booking.driverAccountId = driver.id;
      booking.acceptedAt = new Date().toISOString();
      booking.offerToDriverId = null;
      booking.offerExpiresAt = null;
    } else {
      booking.declinedDriverIds = [
        ...new Set([...(booking.declinedDriverIds || []), driver.id]),
      ];
      booking.status = "pending_dispatch";
      booking.offerToDriverId = null;
      booking.offerExpiresAt = null;
      offerNextDriver(booking);
    }
    try {
      await saveBookings();
    } catch (error) {
      Object.assign(booking, previousState);
      console.error("Driver offer response storage failed:", error.message);
      sendError(response, 500, "Your response could not be saved.");
      return;
    }
    sendJson(response, 200, { status: booking.status });
    return;
  }

  const driverActionMatch = pathname.match(/^\/api\/driver\/bookings\/([0-9a-f-]+)\/action$/i);
  if (request.method === "POST" && driverActionMatch) {
    if (!isSameOrigin(request)) {
      sendError(response, 403, "Trip action origin was rejected.");
      return;
    }
    const driver = getAuthenticatedUser(request);
    if (!driver || driver.role !== "driver") {
      sendError(response, driver ? 403 : 401, "Driver access is required.");
      return;
    }
    if (driver.driverVerificationStatus !== "approved") {
      sendError(response, 403, "Admin approval of your driver photos is required before updating trips.");
      return;
    }
    let body;
    try {
      body = await readRequestBody(request);
    } catch (error) {
      sendError(response, error.status || 400, error.message);
      return;
    }
    const booking = bookings.find((candidate) =>
      candidate.id === driverActionMatch[1] && candidate.driverAccountId === driver.id,
    );
    if (!booking) {
      sendError(response, 404, "Assigned trip not found.");
      return;
    }
    const previousState = { ...booking };
    const transitions = {
      accept: ["assigned", "accepted"],
      arrived: ["accepted", "arrived_pickup"],
      start: ["arrived_pickup", "in_progress"],
    };
    if (body.action === "accept" && !driverIsAvailable(driver)) {
      sendError(response, 409, "Go online and share your current location before accepting this trip.");
      return;
    }
    if (body.action === "arrived") {
      if (booking.status !== transitions.arrived[0] || !isRecentDriverLocation(driver)) {
        sendError(response, 409, "Update your location and accept the trip before confirming arrival.");
        return;
      }
      if (Number.isFinite(driver.currentLocationAccuracy) && driver.currentLocationAccuracy > 100) {
        sendError(response, 409, "Wait for a more accurate GPS fix before confirming pickup arrival.");
        return;
      }
      if (distanceKm(driver.currentLocation, booking.pickupLocation) > 0.5) {
        sendError(response, 409, "You must be within 500 metres of the booked pickup to confirm arrival.");
        return;
      }
      booking.status = transitions.arrived[1];
    } else if (transitions[body.action] && booking.status === transitions[body.action][0]) {
      booking.status = transitions[body.action][1];
      if (body.action === "accept") {
        booking.acceptedAt = new Date().toISOString();
      }
      if (body.action === "start") {
        booking.startedAt = new Date().toISOString();
      }
    } else {
      sendError(response, 409, "That trip action is not available in the current status.");
      return;
    }
    try {
      await saveBookings();
    } catch (error) {
      Object.assign(booking, previousState);
      console.error("Driver trip action storage failed:", error.message);
      sendError(response, 500, "The trip action could not be saved.");
      return;
    }
    sendJson(response, 200, { booking: accountBookingView(booking, driver) });
    return;
  }

  if (request.method === "PATCH" && pathname === "/api/account/profile") {
    if (!isSameOrigin(request)) {
      sendError(response, 403, "Profile update origin was rejected.");
      return;
    }
    const user = getAuthenticatedUser(request);
    if (!user) {
      sendError(response, 401, "Sign in to update your profile.");
      return;
    }
    let body;
    try {
      body = await readRequestBody(request);
    } catch (error) {
      sendError(response, error.status || 400, error.message);
      return;
    }
    const validation = validateAccount(
      { ...user, ...body, email: user.email },
      { creating: false, role: user.role },
    );
    if (validation.error) {
      sendError(response, 422, validation.error);
      return;
    }
    const profileFields = { ...validation.value };
    delete profileFields.password;
    const previousProfile = { ...user };
    Object.assign(user, profileFields);
    try {
      await saveUsers();
    } catch (error) {
      Object.assign(user, previousProfile);
      console.error("Profile storage failed:", error.message);
      sendError(response, 500, "Your profile could not be saved.");
      return;
    }
    sendJson(response, 200, { user: publicUser(user) });
    return;
  }

  if (request.method === "POST" && pathname === "/api/account/password") {
    if (!isSameOrigin(request)) {
      sendError(response, 403, "Password update origin was rejected.");
      return;
    }
    const user = getAuthenticatedUser(request);
    if (!user) {
      sendError(response, 401, "Sign in to change your password.");
      return;
    }
    let body;
    try {
      body = await readRequestBody(request);
    } catch (error) {
      sendError(response, error.status || 400, error.message);
      return;
    }
    const currentPassword = typeof body.currentPassword === "string" ? body.currentPassword : "";
    const newPassword = typeof body.newPassword === "string" ? body.newPassword : "";
    if (!(await verifyPassword(currentPassword, user))) {
      sendError(response, 401, "Current password is incorrect.");
      return;
    }
    if (newPassword.length < 12 || newPassword.length > 128) {
      sendError(response, 422, "Choose a new password between 12 and 128 characters.");
      return;
    }
    const previousPassword = {
      passwordSalt: user.passwordSalt,
      passwordHash: user.passwordHash,
    };
    Object.assign(user, await hashPassword(newPassword));
    try {
      await saveUsers();
    } catch (error) {
      Object.assign(user, previousPassword);
      console.error("Password storage failed:", error.message);
      sendError(response, 500, "Your new password could not be saved.");
      return;
    }
    for (const [key, session] of sessions) {
      if (session.userId === user.id) {
        sessions.delete(key);
      }
    }
    clearSession(request, response);
    sendJson(response, 200, { passwordChanged: true });
    return;
  }

  if (request.method === "GET" && pathname === "/api/admin/users") {
    const user = getAuthenticatedUser(request);
    if (!user || user.role !== "admin") {
      sendError(response, user ? 403 : 401, "Admin access is required.");
      return;
    }
    sendJson(response, 200, {
      users: users.map((account) => {
        const hasRecentLocation = account.role === "driver" &&
          account.driverVerificationStatus === "approved" &&
          isRecentDriverLocation(account);
        return {
          ...publicUser(account),
          currentLocation: hasRecentLocation ? account.currentLocation : null,
          locationUpdatedAt: hasRecentLocation ? account.locationUpdatedAt : null,
        };
      }),
    });
    return;
  }

  const driverVerificationImageMatch = pathname.match(
    /^\/api\/admin\/drivers\/([0-9a-f-]{36})\/verification\/(profile|capture)$/i,
  );
  if (request.method === "GET" && driverVerificationImageMatch) {
    const admin = getAuthenticatedUser(request);
    if (!admin || admin.role !== "admin") {
      sendError(response, admin ? 403 : 401, "Admin access is required.");
      return;
    }
    const driver = users.find((candidate) =>
      candidate.id === driverVerificationImageMatch[1] && candidate.role === "driver",
    );
    const kind = driverVerificationImageMatch[2];
    if (!driver || (kind === "capture" && driver.driverVerificationStatus !== "pending_review")) {
      sendError(response, 404, "Verification image not found.");
      return;
    }
    try {
      const image = await readDriverVerificationImage(driver.id, kind);
      if (!image) {
        sendError(response, 404, "Verification image not found.");
        return;
      }
      response.writeHead(200, {
        "Content-Type": "image/jpeg",
        "Content-Length": image.length,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      response.end(image);
    } catch (error) {
      console.error("Driver verification image read failed:", error.message);
      sendError(response, 500, "The verification image could not be loaded.");
    }
    return;
  }

  const driverVerificationReviewMatch = pathname.match(
    /^\/api\/admin\/drivers\/([0-9a-f-]{36})\/verification$/i,
  );
  if (request.method === "POST" && driverVerificationReviewMatch) {
    if (!isSameOrigin(request)) {
      sendError(response, 403, "Verification review origin was rejected.");
      return;
    }
    const admin = getAuthenticatedUser(request);
    if (!admin || admin.role !== "admin") {
      sendError(response, admin ? 403 : 401, "Admin access is required.");
      return;
    }
    let body;
    try {
      body = await readRequestBody(request);
    } catch (error) {
      sendError(response, error.status || 400, error.message);
      return;
    }
    if (!["approve", "reject"].includes(body.decision)) {
      sendError(response, 422, "Choose approve or reject.");
      return;
    }
    const reviewNote = typeof body.note === "string" ? body.note.trim() : "";
    if (reviewNote.length > 300) {
      sendError(response, 422, "Review notes must be 300 characters or fewer.");
      return;
    }
    const driver = users.find((candidate) =>
      candidate.id === driverVerificationReviewMatch[1] && candidate.role === "driver",
    );
    if (!driver) {
      sendError(response, 404, "Driver account not found.");
      return;
    }
    if (driver.driverVerificationStatus !== "pending_review") {
      sendError(response, 409, "This driver is not awaiting photo review.");
      return;
    }
    if (driverVerificationOperations.has(driver.id)) {
      sendError(response, 409, "A driver photo verification update is already in progress.");
      return;
    }
    driverVerificationOperations.add(driver.id);

    let capture;
    try {
      const profile = await readDriverVerificationImage(driver.id, "profile");
      capture = await readDriverVerificationImage(driver.id, "capture");
      if (!profile || !capture) {
        driverVerificationOperations.delete(driver.id);
        sendError(response, 409, "A submitted photo is missing. Ask the driver to resubmit.");
        return;
      }
      if (!(await removeDriverVerificationImage(driver.id, "capture"))) {
        driverVerificationOperations.delete(driver.id);
        sendError(response, 409, "The live capture was already removed. Refresh and retry the review.");
        return;
      }
    } catch (error) {
      driverVerificationOperations.delete(driver.id);
      console.error("Driver verification capture deletion failed:", error.message);
      sendError(response, 500, "The live capture could not be deleted; no review decision was saved.");
      return;
    }

    const previousReview = {
      driverVerificationStatus: driver.driverVerificationStatus,
      driverVerificationReviewedAt: driver.driverVerificationReviewedAt,
      driverVerificationReviewedBy: driver.driverVerificationReviewedBy,
      driverVerificationReviewNote: driver.driverVerificationReviewNote,
    };
    driver.driverVerificationStatus = body.decision === "approve" ? "approved" : "rejected";
    driver.driverVerificationReviewedAt = new Date().toISOString();
    driver.driverVerificationReviewedBy = admin.id;
    driver.driverVerificationReviewNote = reviewNote || (
      body.decision === "reject"
        ? "Please upload a clear profile photo and capture a new selfie for manual review."
        : ""
    );
    try {
      await saveUsers();
    } catch (error) {
      Object.assign(driver, previousReview);
      try {
        await writeDriverVerificationImage(driver.id, "capture", capture);
      } catch (restoreError) {
        console.error("Driver verification capture restore failed:", restoreError.message);
      }
      driverVerificationOperations.delete(driver.id);
      console.error("Driver verification decision storage failed:", error.message);
      sendError(response, 500, "The review decision could not be saved.");
      return;
    }
    driverVerificationOperations.delete(driver.id);
    sendJson(response, 200, { user: publicUser(driver) });
    return;
  }

  if (request.method === "POST" && pathname === "/api/admin/users") {
    if (!isSameOrigin(request)) {
      sendError(response, 403, "Account creation origin was rejected.");
      return;
    }
    const admin = getAuthenticatedUser(request);
    if (!admin || admin.role !== "admin") {
      sendError(response, admin ? 403 : 401, "Admin access is required.");
      return;
    }
    let body;
    try {
      body = await readRequestBody(request);
    } catch (error) {
      sendError(response, error.status || 400, error.message);
      return;
    }
    const validation = validateAccount(body, { creating: true });
    if (validation.error) {
      sendError(response, 422, validation.error);
      return;
    }
    if (users.some((candidate) => candidate.email === validation.value.email)) {
      sendError(response, 409, "An account already uses that email address.");
      return;
    }
    const newUser = await createUserRecord(validation.value);
    users.push(newUser);
    try {
      await saveUsers();
    } catch (error) {
      users = users.filter((candidate) => candidate.id !== newUser.id);
      console.error("Account storage failed:", error.message);
      sendError(response, 500, "The account could not be created.");
      return;
    }
    sendJson(response, 201, { user: publicUser(newUser) });
    return;
  }

  if (request.method === "GET" && pathname === "/api/admin/bookings") {
    const user = getAuthenticatedUser(request);
    if (!user || user.role !== "admin") {
      sendError(response, user ? 403 : 401, "Admin access is required.");
      return;
    }
    sendJson(response, 200, { bookings: bookings.map(adminBookingView) });
    return;
  }

  const assignBookingMatch = pathname.match(/^\/api\/admin\/bookings\/([0-9a-f-]+)\/assign$/i);
  if (request.method === "POST" && assignBookingMatch) {
    if (!isSameOrigin(request)) {
      sendError(response, 403, "Assignment request origin was rejected.");
      return;
    }
    const admin = getAuthenticatedUser(request);
    if (!admin || admin.role !== "admin") {
      sendError(response, admin ? 403 : 401, "Admin access is required.");
      return;
    }
    const booking = bookings.find((candidate) => candidate.id === assignBookingMatch[1]);
    if (!booking) {
      sendError(response, 404, "Booking not found.");
      return;
    }
    if (["in_progress", "awaiting_rider_confirmation", "completed"].includes(booking.status)) {
      sendError(response, 409, "A trip already underway or completed cannot be reassigned.");
      return;
    }
    let body;
    try {
      body = await readRequestBody(request);
    } catch (error) {
      sendError(response, error.status || 400, error.message);
      return;
    }
    const driverId = typeof body.driverId === "string" ? body.driverId : "";
    const driver = driverId ? users.find((candidate) => candidate.id === driverId) : null;
    if (driverId && (!driver || driver.role !== "driver")) {
      sendError(response, 422, "Choose a valid driver account.");
      return;
    }
    if (driver && driver.driverVerificationStatus !== "approved") {
      sendError(response, 409, "Only drivers with approved photo verification can be assigned.");
      return;
    }
    if (driver && !driverIsAvailable(driver)) {
      sendError(response, 409, "The selected driver must be online and sharing a recent location.");
      return;
    }
    if (driver && driverHasActiveTrip(driver.id, booking.id)) {
      sendError(response, 409, "That driver already has an active trip.");
      return;
    }
    const previousState = { ...booking };
    booking.driverAccountId = driver?.id || null;
    booking.status = driver ? "assigned" : "pending_dispatch";
    booking.offerToDriverId = null;
    booking.offerExpiresAt = null;
    booking.declinedDriverIds = [];
    try {
      await saveBookings();
    } catch (error) {
      Object.assign(booking, previousState);
      console.error("Driver assignment storage failed:", error.message);
      sendError(response, 500, "The driver assignment could not be saved.");
      return;
    }
    if (previousState.driverAccountId !== booking.driverAccountId) {
      riderLocations.delete(booking.id);
    }
    sendJson(response, 200, { booking: adminBookingView(booking) });
    return;
  }

  if (request.method === "POST" && pathname === "/api/bookings") {
    const account = getAuthenticatedUser(request);
    if (!account) {
      sendError(response, 401, "Create a rider account or sign in before booking.");
      return;
    }
    if (account.role !== "rider") {
      sendError(response, 403, "Only rider accounts can place a booking.");
      return;
    }

    let body;
    try {
      body = await readRequestBody(request);
    } catch (error) {
      sendError(response, error.status || 400, error.message);
      return;
    }

    const bookingInput = { ...body, name: account.name, phone: account.phone };
    const validation = validateBooking(bookingInput);
    if (validation.error) {
      sendError(response, 422, validation.error);
      return;
    }

    const booking = validation.value;
    booking.customerAccountId = account.id;
    booking.emergencyContactName = account.emergencyContactName || "";
    booking.emergencyContactPhone = account.emergencyContactPhone || "";
    bookings.push(booking);
    if (!booking.scheduledAt || new Date(booking.scheduledAt).getTime() <= Date.now() + 10 * 60 * 1000) {
      offerNextDriver(booking);
    }
    try {
      await saveBookings();
    } catch (error) {
      bookings = bookings.filter((item) => item.id !== booking.id);
      console.error("Booking storage failed:", error.message);
      sendError(response, 500, "The booking could not be saved. Please try again.");
      return;
    }

    let emailNotification = { status: "not_configured" };
    if (configuredForEmail()) {
      try {
        await sendDriverBookingEmail(booking);
        emailNotification = { status: "sent" };
      } catch (error) {
        console.error("Driver Gmail notification failed:", error.message);
        emailNotification = { status: "failed" };
      }
    }

    sendJson(response, 201, {
      booking: publicBooking(booking),
      tripSnapshot: {
        pickup: booking.pickup,
        destination: booking.destination,
        pickupLocation: booking.pickupLocation,
        destinationLocation: booking.destinationLocation,
        estimatedKm: booking.estimatedKm,
        ratePerKm: booking.ratePerKm,
        estimatedFare: booking.estimatedFare,
      },
      emailNotification,
      demo: true,
      accountBooking: Boolean(account),
      message: booking.status === "offered"
        ? "Request saved. A nearby driver has been offered the trip."
        : "Request saved. It will be offered when an eligible driver is online nearby.",
    });
    return;
  }

  const completeTripMatch = pathname.match(/^\/api\/bookings\/([0-9a-f-]+)\/complete$/i);
  if (request.method === "POST" && completeTripMatch) {
    const booking = bookings.find((item) => item.id === completeTripMatch[1]);
    if (!booking) {
      sendError(response, 404, "Booking not found.");
      return;
    }
    if (!isSameOrigin(request)) {
      sendError(response, 403, "Trip closeout request origin was rejected.");
      return;
    }
    const user = getAuthenticatedUser(request);
    if (!user || (user.role !== "admin" && (user.role !== "driver" || user.id !== booking.driverAccountId))) {
      sendError(response, user ? 403 : 401, "Only the assigned driver or an admin can close out this trip.");
      return;
    }
    if (booking.status === "completed") {
      sendError(response, 409, "This demo trip has already been closed out.");
      return;
    }
    if (booking.status !== "in_progress") {
      sendError(response, 409, "The driver must start this trip before recording its final distance.");
      return;
    }

    let body;
    try {
      body = await readRequestBody(request);
    } catch (error) {
      sendError(response, error.status || 400, error.message);
      return;
    }

    const actualKm = Number(body.actualKm);
    if (!Number.isFinite(actualKm) || actualKm <= 0 || actualKm > 1000) {
      sendError(response, 422, "Enter actual trip kilometres greater than 0 and no more than 1000.");
      return;
    }

    const previousState = {
      actualKm: booking.actualKm,
      finalFare: booking.finalFare,
      driverShare: booking.driverShare,
      adminShare: booking.adminShare,
      status: booking.status,
      completedAt: booking.completedAt,
      driverCompletedAt: booking.driverCompletedAt,
      paymentStatus: booking.paymentStatus,
    };
    booking.actualKm = Math.round(actualKm * 10) / 10;
    booking.finalFare = Math.max(
      0,
      Math.round(booking.actualKm * booking.ratePerKm) - booking.discount,
    );
    const shares = splitFare(booking.finalFare);
    booking.driverShare = shares.driverShare;
    booking.adminShare = shares.adminShare;
    if (booking.customerAccountId) {
      booking.status = "awaiting_rider_confirmation";
      booking.driverCompletedAt = new Date().toISOString();
      booking.paymentStatus = "awaiting_rider_confirmation";
    } else {
      booking.status = "completed";
      booking.completedAt = new Date().toISOString();
      booking.paymentStatus = booking.paymentMethod === "cash" ? "pay_driver" : "not_started";
    }

    try {
      await saveBookings();
    } catch (error) {
      Object.assign(booking, previousState);
      console.error("Trip closeout storage failed:", error.message);
      sendError(response, 500, "The final trip fare could not be saved.");
      return;
    }

    riderLocations.delete(booking.id);
    sendJson(response, 200, { booking: publicBooking(booking), demo: true });
    return;
  }

  const waveCheckoutMatch = pathname.match(/^\/api\/bookings\/([0-9a-f-]+)\/wave-checkout$/i);
  if (request.method === "POST" && waveCheckoutMatch) {
    if (!isSameOrigin(request)) {
      sendError(response, 403, "Payment request origin was rejected.");
      return;
    }
    const booking = bookings.find((item) => item.id === waveCheckoutMatch[1]);
    if (!booking) {
      sendError(response, 404, "Booking not found.");
      return;
    }
    if (booking.customerAccountId) {
      const user = getAuthenticatedUser(request);
      if (!user || (user.role !== "admin" && user.id !== booking.customerAccountId)) {
        sendError(response, user ? 403 : 401, "Only the booking rider or an admin can start payment.");
        return;
      }
    }
    if (booking.paymentMethod !== "wave") {
      sendError(response, 409, "This booking did not select Wave Mobile Money.");
      return;
    }
    if (booking.status !== "completed" || !Number.isFinite(booking.finalFare)) {
      sendError(response, 409, "Enter the actual trip kilometres before starting Wave checkout.");
      return;
    }
    try {
      const checkoutUrl = await createWaveCheckout(booking);
      sendJson(response, 200, { checkoutUrl, paymentStatus: booking.paymentStatus });
    } catch (error) {
      console.error("Wave checkout failed:", error.message);
      sendError(response, error.status || 502, error.message);
    }
    return;
  }

  const paymentStatusMatch = pathname.match(/^\/api\/bookings\/([0-9a-f-]+)\/payment$/i);
  if (request.method === "GET" && paymentStatusMatch) {
    const booking = bookings.find((item) => item.id === paymentStatusMatch[1]);
    if (!booking) {
      sendError(response, 404, "Booking not found.");
      return;
    }
    if (booking.customerAccountId) {
      const user = getAuthenticatedUser(request);
      if (!user || (user.role !== "admin" && user.id !== booking.customerAccountId)) {
        sendError(response, user ? 403 : 401, "Only the booking rider or an admin can view payment status.");
        return;
      }
    }
    try {
      await refreshWavePayment(booking);
      sendJson(response, 200, {
        booking: publicBooking(booking),
        waveConfigured: configuredForWave(),
      });
    } catch (error) {
      console.error("Wave payment status check failed:", error.message);
      sendError(response, 502, "Payment status is temporarily unavailable.");
    }
    return;
  }

  if (["GET", "HEAD"].includes(request.method) && staticFiles[pathname]) {
    const { file, type } = staticFiles[pathname];
    try {
      const content = await fs.readFile(path.join(__dirname, file));
      response.writeHead(200, {
        "Content-Type": type,
        "Cache-Control": "no-cache",
        "X-Content-Type-Options": "nosniff",
      });
      response.end(request.method === "HEAD" ? undefined : content);
    } catch (error) {
      console.error("Static file read failed:", error.message);
      sendError(response, 500, "The app could not be loaded.");
    }
    return;
  }

  sendError(response, 404, "Not found.");
}

async function start() {
  await fs.mkdir(path.dirname(BOOKINGS_FILE), { recursive: true, mode: 0o700 });
  try {
    const content = await fs.readFile(BOOKINGS_FILE, "utf8");
    bookings = JSON.parse(content);
    if (!Array.isArray(bookings)) {
      throw new Error("Booking data file must contain an array.");
    }
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw error;
    }
    await fs.writeFile(BOOKINGS_FILE, "[]\n", { mode: 0o600 });
  }

  try {
    const content = await fs.readFile(USERS_FILE, "utf8");
    users = JSON.parse(content);
    if (!Array.isArray(users)) {
      throw new Error("User data file must contain an array.");
    }
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw error;
    }
    await fs.writeFile(USERS_FILE, "[]\n", { mode: 0o600 });
  }

  if (!users.some((user) => user.role === "admin")) {
    if (!BOOTSTRAP_ADMIN_EMAIL || !BOOTSTRAP_ADMIN_PASSWORD) {
      console.warn("Admin login is not initialized. Set BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD in .env.");
    } else {
      if (!isValidEmail(BOOTSTRAP_ADMIN_EMAIL)) {
        throw new Error("BOOTSTRAP_ADMIN_EMAIL must be a valid email address.");
      }
      if (BOOTSTRAP_ADMIN_PASSWORD.length < 12 || BOOTSTRAP_ADMIN_PASSWORD.length > 128) {
        throw new Error("BOOTSTRAP_ADMIN_PASSWORD must be between 12 and 128 characters.");
      }
      if (users.some((user) => user.email === BOOTSTRAP_ADMIN_EMAIL)) {
        throw new Error("BOOTSTRAP_ADMIN_EMAIL is already used by a non-admin account.");
      }
      const password = await hashPassword(BOOTSTRAP_ADMIN_PASSWORD);
      users.push({
        id: randomUUID(),
        role: "admin",
        name: "Ride Gambia Admin",
        email: BOOTSTRAP_ADMIN_EMAIL,
        phone: "",
        emergencyContactName: "",
        emergencyContactPhone: "",
        vehicleType: "",
        vehicleRegistration: "",
        driverLicenseNumber: "",
        ...password,
        createdAt: new Date().toISOString(),
      });
      await saveUsers();
      console.log("Initial admin account created.");
    }
  }

  const server = http.createServer((request, response) => {
    handleRequest(request, response).catch((error) => {
      console.error("Request failed:", error.message);
      if (!response.headersSent) {
        sendError(response, 500, "The request could not be completed.");
      } else {
        response.destroy();
      }
    });
  });

  server.listen(PORT, HOST, () => {
    console.log(`Ride Gambia demo available at http://${HOST}:${PORT}`);
  });
}

start().catch((error) => {
  console.error("Server startup failed:", error.message);
  process.exitCode = 1;
});
