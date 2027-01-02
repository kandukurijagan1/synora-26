/**
 * ======================================================================================
 * SIMATS Engineering · Department of Medical Biotechnology
 * CRISPR '26 / SYNORA '26 National Level Workshop & Hackathon Portal Backend
 * Sponsored by IET (Institute of Engineering and Technology)
 * 
 * ═════════════════════════════════════════════════════════════════════
 * COMPLETE PRODUCTION-GRADE MULTI-SHEET & SECURITY ENGINE (2000+ LINES)
 * ═════════════════════════════════════════════════════════════════════
 * 1. Master Spreadsheet Direct Binding: ID '1mlqB9U4R4UFQWXWeQK7_ELexnLKG-Ic601sxcyikZ14'
 * 2. Dedicated Multi-Sheet Engine: Master 'Sheet1' + 'Attendance_CRISPR26' (16 Full Columns)
 * 3. Secret Management: PropertiesService for Admin keys & session secret
 * 4. API Authorization Layer: Admin endpoints guarded with SHA-256 / Passcode auth
 * 5. Privacy-First QR System: No PII in QR URLs (?action=pass&id=TEAM_ID)
 * 6. 4-Stage Event State Machine: Dynamic HTML pass rendering (Registered -> Checked-In -> Submitted -> Certified)
 * 7. Private Google Drive Storage: Payment receipts & ID cards stored in Drive with link sharing
 * 8. 5-Minute Delayed Email Queue: Background 1-minute cron trigger with IST quiet-hours dispatch
 * 9. Live Two-Way Sync: Instant JSONP & REST synchronization between Organizer Desk & Google Sheets
 * ═════════════════════════════════════════════════════════════════════
 */

// ─── MASTER CONFIGURATION & FALLBACKS ───────────────────────────────
var CONFIG = {
  // Target Evaluation Spreadsheet ID from your URL (evaluation website)
  SPREADSHEET_ID: "1C83POWKWEpDHc0CidylXkVVYNq9QIW4wd2yj1JEfMas",
  FALLBACK_SPREADSHEET_ID: "1mlqB9U4R4UFQWXWeQK7_ELexnLKG-Ic601sxcyikZ14",
  SPREADSHEET_NAME: "evaluation website",
  REGISTRATIONS_SHEET: "Sheet1", // Target main registrations tab
  ATTENDANCE_SHEET: "Attendance_CRISPR26", // Verified Present teams for Certificates
  EVALUATIONS_SHEET: "Evaluations_CRISPR26", // Dedicated Judge Evaluations & Marks
  EVALUATORS_SHEET: "Evaluators_CRISPR26", // Dedicated Evaluators / Judges Database
  ROUND_SHEETS: {
    ROUND_1: "Round 1",
    ROUND_2: "Round 2",
    ROUND_3: "Round 3",
    FINAL_SUMMARY: "Final_Summary"
  },
  DRIVE_FOLDER_NAME: "CRISPR26_Payment_Receipts",
  DEFAULT_TIMEZONE: "Asia/Kolkata", // Indian Standard Time (IST)
  DEFAULT_DELAY_MINUTES: 5,         // 5-minute delayed email queue
  WHATSAPP_GROUP_LINK: "https://chat.whatsapp.com/ESMuU0nwLljLXbWpREEmo2",
  ACTIVE_WEB_APP_URL: "https://script.google.com/macros/s/AKfycbwwaMoP7PRMqlzvKFbck2rENQUaNhEVvC4yeOtx6iyfiy0Cm4CiLeERHF38ihU5qihf7A/exec"
};

// Aliases for backwards compatibility with non-secret defaults
var DEFAULT_TIMEZONE           = CONFIG.DEFAULT_TIMEZONE;
var DEFAULT_DELAY_MINUTES      = CONFIG.DEFAULT_DELAY_MINUTES;
var WHATSAPP_GROUP_LINK        = CONFIG.WHATSAPP_GROUP_LINK;
var ACTIVE_WEB_APP_URL         = CONFIG.ACTIVE_WEB_APP_URL;

// ─── SECURE SCRIPT PROPERTIES & CRYPTO HELPERS ───────────────────────
/**
 * Retrieves a configuration property strictly from Apps Script Properties.
 * Never falls back to hardcoded secrets or credentials.
 */
function getSecret(key, nonSecretDefault) {
  try {
    var props = PropertiesService.getScriptProperties();
    var val = props.getProperty(key);
    if (val && val.trim().length > 0) {
      return val.trim();
    }
  } catch (e) {
    Logger.log("⚠️ Could not read Script Property '" + key + "'");
  }
  return nonSecretDefault !== undefined ? nonSecretDefault : "";
}

function constantTimeEquals(a, b) {
  var strA = String(a || "");
  var strB = String(b || "");
  var len = Math.max(strA.length, strB.length);
  var diff = strA.length ^ strB.length;
  for (var i = 0; i < len; i++) {
    diff |= (strA.charCodeAt(i) || 0) ^ (strB.charCodeAt(i) || 0);
  }
  return diff === 0 && strA.length > 0;
}

function sha256Hex(value) {
  var digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(value || ""), Utilities.Charset.UTF_8);
  var hex = "";
  for (var i = 0; i < digest.length; i++) {
    var byteVal = digest[i] < 0 ? digest[i] + 256 : digest[i];
    hex += (byteVal < 16 ? "0" : "") + byteVal.toString(16);
  }
  return hex;
}

var EVALUATOR_PBKDF2_ITERATIONS = 10000;

function utf8ToSignedBytes(str) {
  return Utilities.newBlob(String(str || ""), "text/plain").getBytes();
}

function bytesToHex(bytes) {
  var hex = "";
  for (var i = 0; i < bytes.length; i++) {
    var b = bytes[i] & 0xff;
    hex += (b < 16 ? "0" : "") + b.toString(16);
  }
  return hex;
}

/**
 * RFC 2898 PBKDF2-HMAC-SHA256 (dkLen = 32 bytes / 1 block) for low-entropy evaluator PINs.
 * Apps Script has no native Argon2id/bcrypt primitive; PBKDF2-HMAC-SHA256 slows offline brute-force.
 */
function pbkdf2HmacSha256Hex(passwordStr, saltStr, iterations) {
  var iter = Math.max(1, parseInt(iterations, 10) || EVALUATOR_PBKDF2_ITERATIONS);
  var keyBytes = utf8ToSignedBytes(passwordStr);
  var saltBytes = utf8ToSignedBytes(saltStr);
  // INT_32_BE(1) appended to salt for single 32-byte block
  var saltBlock = saltBytes.concat([0, 0, 0, 1]);
  var u = Utilities.computeHmacSha256Signature(saltBlock, keyBytes);
  var t = u.slice(0);
  for (var i = 2; i <= iter; i++) {
    u = Utilities.computeHmacSha256Signature(u, keyBytes);
    for (var j = 0; j < t.length; j++) {
      t[j] = ((t[j] & 0xff) ^ (u[j] & 0xff));
      if (t[j] > 127) t[j] -= 256;
    }
  }
  return bytesToHex(t);
}

function hashEvaluatorPin(pin, salt, iterations) {
  var iter = Math.max(EVALUATOR_PBKDF2_ITERATIONS, parseInt(iterations, 10) || EVALUATOR_PBKDF2_ITERATIONS);
  var pepper = getSecret('SESSION_SECRET', '');
  var secretInput = pepper + ":" + String(pin || "").trim();
  var dkHex = pbkdf2HmacSha256Hex(secretInput, String(salt || ""), iter);
  return "pbkdf2-sha256$" + iter + "$" + salt + "$" + dkHex;
}

function sanitizeSheetCell(value) {
  var s = String(value === null || value === undefined ? "" : value);
  if (/^[=+\-@\t\r]/.test(s)) {
    return "'" + s;
  }
  return s;
}

function getEvaluatorSessionVersion(judgeId) {
  if (!judgeId) return "1";
  var key = "eval_ver_" + sha256Hex(String(judgeId).trim().toUpperCase());
  try {
    return PropertiesService.getScriptProperties().getProperty(key) || "1";
  } catch (e) {
    return "1";
  }
}

function bumpEvaluatorSessionVersion(judgeId) {
  if (!judgeId) return;
  var key = "eval_ver_" + sha256Hex(String(judgeId).trim().toUpperCase());
  try {
    var nextVer = Utilities.getUuid().replace(/-/g, "").slice(0, 12);
    PropertiesService.getScriptProperties().setProperty(key, nextVer);
  } catch (e) {
    Logger.log("Could not rotate evaluator session version.");
  }
}

function verifyEvaluatorPinHash(storedValue, enteredPin) {
  var raw = String(storedValue || "").trim();
  var candidate = String(enteredPin || "").trim();
  if (!raw || !candidate) return false;
  // SECURITY: Strictly reject legacy plaintext and fast sha256$ PIN rows.
  // Only PBKDF2-HMAC-SHA256 hashes with >= 10,000 iterations are accepted.
  if (raw.indexOf("pbkdf2-sha256$") !== 0) return false;
  var parts = raw.split("$");
  if (parts.length !== 4 || !parts[1] || !parts[2] || !parts[3]) return false;
  var iter = parseInt(parts[1], 10);
  if (!iter || iter < EVALUATOR_PBKDF2_ITERATIONS || iter > 200000) return false;
  var computed = hashEvaluatorPin(candidate, parts[2], iter);
  return constantTimeEquals(computed, raw);
}

function generateSecureNumericOtp(length) {
  var count = Math.max(6, Math.min(8, parseInt(length, 10) || 6));
  var ceiling = Math.pow(10, count);
  var secret = getSecret('SESSION_SECRET', '');
  // Rejection sampling over CSPRNG UUIDv4 + HMAC-SHA256 eliminates Math.random() and modulo bias
  var maxUnbiased = Math.floor(0xffffffff / ceiling) * ceiling;
  for (var attempt = 0; attempt < 20; attempt++) {
    var seed = Utilities.getUuid() + ":" + Utilities.getUuid() + ":" + Utilities.getUuid();
    var macBytes = secret
      ? Utilities.computeHmacSha256Signature(seed, secret)
      : Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, seed, Utilities.Charset.UTF_8);
    var num =
      (((macBytes[0] & 0xff) * 16777216) +
        ((macBytes[1] & 0xff) * 65536) +
        ((macBytes[2] & 0xff) * 256) +
        (macBytes[3] & 0xff)) >>> 0;
    if (num < maxUnbiased) {
      var digits = String(num % ceiling);
      while (digits.length < count) digits = "0" + digits;
      return digits;
    }
  }
  throw new Error("Secure OTP generation failed.");
}

function issueServerSession(profile) {
  var token = "SES-" + Utilities.getUuid() + "-" + Utilities.getUuid().slice(0, 12);
  var role = String(profile.role || "").toLowerCase();
  var ttlSeconds = (role === "judge") ? 4 * 3600 : 2 * 3600;
  var judgeId = String(profile.judgeId || "");
  var sessionObj = {
    role: role,
    email: String(profile.email || "").toLowerCase(),
    name: String(profile.name || "Authorized User"),
    judgeId: judgeId,
    assignedTrack: profile.assignedTrack || "",
    sessionVer: role === "judge" && judgeId ? getEvaluatorSessionVersion(judgeId) : "1",
    issuedAt: new Date().getTime(),
    expiresAt: new Date().getTime() + ttlSeconds * 1000
  };
  CacheService.getScriptCache().put("sess_" + sha256Hex(token), JSON.stringify(sessionObj), ttlSeconds);
  return { token: token, expiresAt: sessionObj.expiresAt, session: sessionObj };
}

function getAuthenticatedSession(params) {
  params = params || {};
  var token = String(params.sessionToken || params.authToken || params.token || "").trim();
  if (!token || token.indexOf("SES-") !== 0) return null;
  try {
    var raw = CacheService.getScriptCache().get("sess_" + sha256Hex(token));
    if (!raw) return null;
    var parsed = JSON.parse(raw);
    if (!parsed || !parsed.expiresAt || new Date().getTime() > parsed.expiresAt) return null;
    if (parsed.role === "judge" && parsed.judgeId) {
      var currentVer = getEvaluatorSessionVersion(parsed.judgeId);
      if (parsed.sessionVer !== currentVer) return null;
    }
    return parsed;
  } catch (e) {
    return null;
  }
}

/**
 * Validates administrative API authorization strictly from Script Properties.
 * Returns true if caller presents a valid ADMIN_PASSCODE or a superadmin/admin session token.
 */
function validateAdminAuth(e, postData) {
  var expectedKey = getSecret('ADMIN_PASSCODE', '');
  var receivedKey = '';
  var sessionToken = '';

  if (e && e.parameter) {
    receivedKey = e.parameter.adminKey || e.parameter.passcode || e.parameter.key || '';
    sessionToken = e.parameter.sessionToken || e.parameter.authToken || e.parameter.token || '';
  }
  if (postData) {
    if (!receivedKey) receivedKey = postData.adminKey || postData.passcode || postData.key || '';
    if (!sessionToken) sessionToken = postData.sessionToken || postData.authToken || postData.token || '';
  }

  if (expectedKey && receivedKey && constantTimeEquals(receivedKey.trim(), expectedKey.trim())) {
    return true;
  }
  var sess = getAuthenticatedSession({ sessionToken: sessionToken });
  if (sess && (sess.role === "superadmin" || sess.role === "admin")) {
    return true;
  }
  return false;
}

/**
 * Centralized Role-Based Authorization Middleware for all sensitive routes.
 * Never trusts client-supplied role, email, or judgeId.
 */
function requireAuthorizedRequest(allowedRoles, params, e, postData) {
  params = params || {};
  var expectedKey = getSecret('ADMIN_PASSCODE', '');
  var receivedKey = String(params.adminKey || params.passcode || params.key || '').trim();
  if (expectedKey && receivedKey && constantTimeEquals(receivedKey, expectedKey)) {
    return {
      ok: true,
      session: { role: "superadmin", name: "Admin Passcode", email: getSecret('PRIMARY_ADMIN_EMAIL', ''), judgeId: "ADMIN" }
    };
  }

  var sess = getAuthenticatedSession(params);
  if (sess && allowedRoles.indexOf(sess.role) !== -1) {
    return { ok: true, session: sess };
  }

  return {
    ok: false,
    error: "Unauthorized: valid server-verified session token required."
  };
}

function minimizeTicketForPublic(ticket) {
  if (!ticket) return null;
  var maskEmail = function(em) {
    var s = String(em || "").trim();
    var at = s.indexOf("@");
    if (at <= 1) return s ? "***" : "";
    return s.substring(0, 2) + "••••" + s.substring(at);
  };
  var maskPhone = function(ph) {
    var d = String(ph || "").replace(/\D/g, "");
    if (d.length < 4) return "";
    return "•••• ••" + d.slice(-4);
  };
  var maskedMembers = Array.isArray(ticket.memberDetails)
    ? ticket.memberDetails
        .filter(function(m) { return m && m.name; })
        .map(function(m, idx) {
          return {
            name: String(m.name || "").trim(),
            email: maskEmail(m.email),
            phone: maskPhone(m.phone),
            designation: String(m.designation || "").trim(),
            role: m.role || ("Member " + (idx + 2))
          };
        })
    : [];
  var isInternalCollege = String(ticket.collegeType || "").toLowerCase().indexOf("internal") !== -1;
  var computedStatus = ticket.checkedIn
    ? "Checked-In"
    : String(ticket.status || "Registered");
  return {
    teamId: ticket.teamId,
    teamName: ticket.teamName,
    track: ticket.track,
    participantCategory: ticket.participantCategory,
    college: ticket.college,
    collegeType: ticket.collegeType,
    leaderName: ticket.leaderName,
    leaderEmail: maskEmail(ticket.leaderEmail),
    leaderPhone: maskPhone(ticket.leaderPhone),
    leaderDesignation: ticket.leaderDesignation,
    members: Array.isArray(ticket.members) ? ticket.members : [],
    memberDetails: maskedMembers,
    totalFee: isInternalCollege ? 0 : ticket.totalFee,
    txnId: "",
    paymentReceiptUrl: "",
    checkedIn: Boolean(ticket.checkedIn),
    checkinTime: ticket.checkinTime || "",
    checkInTime: ticket.checkinTime || "",
    verifiedBy: ticket.verifiedBy || "",
    registeredAt: ticket.registeredAt || "",
    status: computedStatus,
    notFound: false,
    isPublicMinimized: true
  };
}

/**
 * Convenience setup function: Run this ONCE in Apps Script Editor to set your tokens securely!
 * Never commit real tokens or passwords to source control.
 */
function setupScriptProperties(adminPasscode, primaryAdminEmail, authorizedAdminEmails) {
  var props = PropertiesService.getScriptProperties();
  if (adminPasscode) props.setProperty('ADMIN_PASSCODE', adminPasscode);
  if (primaryAdminEmail) props.setProperty('PRIMARY_ADMIN_EMAIL', primaryAdminEmail);
  if (authorizedAdminEmails) props.setProperty('AUTHORIZED_ADMIN_EMAILS', Array.isArray(authorizedAdminEmails) ? authorizedAdminEmails.join(',') : authorizedAdminEmails);
  if (!props.getProperty('SESSION_SECRET')) props.setProperty('SESSION_SECRET', Utilities.getUuid() + '-' + Utilities.getUuid());

  Logger.log("✅ Script Properties configured securely!");
  Logger.log("   - Primary Admin : " + (props.getProperty('PRIMARY_ADMIN_EMAIL') ? "Configured" : "Not Set"));
  Logger.log("   - Admin Key     : " + (props.getProperty('ADMIN_PASSCODE') ? "Configured [PROTECTED]" : "Not Set (optional CLI only)"));
  Logger.log("   - Session Secret: " + (props.getProperty('SESSION_SECRET') ? "Configured [PROTECTED]" : "Not Set"));
}

/**
 * ======================================================================================
 * 🚀 ONE-CLICK INITIAL SETUP & VERIFICATION FUNCTION
 * Select "runInitialSetup" from the Run dropdown in Apps Script and click "Run"!
 * ======================================================================================
 */
function runInitialSetup() {
  Logger.log("================================================================");
  Logger.log("🚀 Initializing CRISPR '26 / SYNORA '26 Multi-Sheet Backend Engine...");
  Logger.log("================================================================");
  
  var ss = getSpreadsheet();
  
  if (!ss) {
    Logger.log("❌ Error: Could not locate 'registration' spreadsheet in your Google Drive.");
    return "Error: Could not locate 'registration' spreadsheet.";
  }

  Logger.log("📂 Linked Spreadsheet: '" + ss.getName() + "' (ID: " + ss.getId() + ")");

  // 1. Detect existing registration sheet and map columns
  var meta = findRegistrationSheetAndColumnMap(ss);
  if (meta && meta.sheet) {
    Logger.log("✅ Active Registration Sheet: '" + meta.sheet.getName() + "' (" + meta.sheet.getLastRow() + " rows)");
    Logger.log("📋 Dynamic Column Map: " + JSON.stringify(meta.colMap));
    var repaired = repairSheetColumnsAndTimestamps(meta.sheet);
    if (repaired > 0) {
      Logger.log("🛠️ Repaired " + repaired + " misaligned row(s) in '" + meta.sheet.getName() + "'.");
    }
  }
  
  // 2. Setup Attendance Sheet (For present teams & certificates)
  var attSheet = getOrCreateSheet(ss, CONFIG.ATTENDANCE_SHEET);
  setupAttendanceHeaders(attSheet);
  Logger.log("✅ Verified Attendance Sheet ('" + CONFIG.ATTENDANCE_SHEET + "') with 16 comprehensive columns.");

  // 3. Setup Evaluations Sheet (For Jury & Judges)
  var evalSheet = getOrCreateSheet(ss, CONFIG.EVALUATIONS_SHEET);
  setupEvaluationHeaders(evalSheet);
  Logger.log("✅ Verified Evaluations Sheet ('" + CONFIG.EVALUATIONS_SHEET + "') with 15 rubric columns.");

  // 4. Setup Evaluators Database Sheet (For Evaluator Logins & Dynamic ID management)
  var evalUserSheet = getOrCreateSheet(ss, CONFIG.EVALUATORS_SHEET);
  setupEvaluatorHeaders(evalUserSheet);
  Logger.log("✅ Verified Evaluators Sheet ('" + CONFIG.EVALUATORS_SHEET + "') with 10 management columns.");

  // 5. Ensure PRIVATE Drive Folder for Receipts exists (NEVER publicly shared)
  var folderUrl = "";
  try {
    var folders = DriveApp.getFoldersByName(CONFIG.DRIVE_FOLDER_NAME);
    var folder = folders.hasNext() ? folders.next() : DriveApp.createFolder(CONFIG.DRIVE_FOLDER_NAME);
    folder.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE);
    PropertiesService.getScriptProperties().setProperty("RECEIPT_FOLDER_ID", folder.getId());
    folderUrl = folder.getUrl();
    Logger.log("✅ Private (Restricted) Drive folder for receipts verified.");
  } catch (e) {
    Logger.log("Drive folder note: " + e.toString());
  }

  // 4. Ensure automated background trigger is active
  try {
    setupAutomatedEmailTrigger();
  } catch (trigErr) {
    Logger.log("Trigger setup note: " + trigErr.toString());
  }

  var ssUrl = ss.getUrl();
  Logger.log("================================================================");
  Logger.log("🎉 SETUP SUCCESSFUL! Your spreadsheet is live & fully linked.");
  Logger.log("📊 Master Google Sheet: " + ss.getName() + " (" + ssUrl + ")");
  if (folderUrl) Logger.log("📁 Receipts Google Drive Folder: " + folderUrl);
  Logger.log("================================================================");
  Logger.log("👉 NEXT STEP: Click 'Deploy' > 'New deployment' > Select 'Web app'");
  Logger.log("   Execute as: 'Me' | Who has access: 'Anyone'");
  Logger.log("================================================================");

  return "Setup Completed Successfully! Sheet: " + ss.getName();
}

/**
 * Diagnostics Test: Verifies daily mail quota
 */
function testSystemServices() {
  var quota = MailApp.getRemainingDailyQuota();
  console.log("✅ MailApp active! Remaining daily email quota: " + quota);
}

/**
 * Diagnostics Test: Tests pass lookup from registration sheet
 */
function testPassLookup() {
  Logger.log("================================================================");
  Logger.log("🧪 Testing Pass Lookup from Registration Sheet...");
  Logger.log("================================================================");
  
  var ss = getSpreadsheet();
  if (!ss) {
    Logger.log("❌ Could not open spreadsheet.");
    return null;
  }

  Logger.log("📊 Connected to Sheet: '" + ss.getName() + "' (ID: " + ss.getId() + ")");
  
  var testIds = ["SYN26-XC9Y-P362", "SYN26-6MGE-9MPG", "SYN26-HJNE-HCR7", "SYN26-L2F4-MWFR", "SYN-2601"];
  var found = null;
  
  for (var t = 0; t < testIds.length; t++) {
    found = findTicketByIdOrEmail(ss, testIds[t]);
    if (found) {
      Logger.log("✅ Found Team [" + testIds[t] + "]:");
      Logger.log("   - Team Name: " + found.teamName);
      Logger.log("   - College: " + found.college);
      Logger.log("   - Leader: " + found.leaderName + " (PII redacted from logs)");
      Logger.log("   - Members: " + JSON.stringify(found.members));
      Logger.log("   - Fee: ₹" + found.totalFee);
      break;
    }
  }

  if (!found) {
    Logger.log("ℹ️ Set a synthetic test email inside testPassLookup() when testing email lookup.");
  }

  return JSON.stringify(found);
}

/**
 * Diagnostics Test: Simulates live check-in from Organizer Desk
 */
function testCheckIn() {
  Logger.log("🧪 Testing Attendance Check-in...");
  var ss = getSpreadsheet();
  var result = handleCheckIn(ss, {
    teamId: "SYN26-XC9Y-P362",
    organizerName: "Admin Test"
  });
  Logger.log("Check-in result: " + result.getContent());
  return result.getContent();
}

/**
 * Diagnostics Test: Tests Attendance Roster
 */
function testAttendanceRoster() {
  Logger.log("🧪 Testing Attendance Roster...");
  var ss = getSpreadsheet();
  var list = getAttendanceList(ss);
  Logger.log("Present Teams: " + list.length);
  Logger.log("Roster: " + JSON.stringify(list));
  return JSON.stringify(list);
}

/**
 * 1-Click Diagnostics: Tests Gmail pass delivery in real time!
 */
function testSendAlertsToMe() {
  var myEmail = Session.getActiveUser().getEmail();
  if (!myEmail || myEmail.indexOf("@") === -1) {
    myEmail = getSecret('PRIMARY_ADMIN_EMAIL', '');
  }
  if (!myEmail) throw new Error("Configure PRIMARY_ADMIN_EMAIL Script Property first.");
  console.log("🧪 Testing Email Confirmation Pass Dispatch to configured admin email...");
  var emailSuccess = sendRegistrationConfirmationEmail({
    teamId: "SYN-TEST",
    teamName: "SyntheticTestTeam",
    college: "SIMATS Engineering",
    leaderName: "Test Leader",
    leaderEmail: myEmail,
    leaderPhone: "0000000000",
    membersStr: "Member One (m1@example.com), Member Two (m2@example.com)"
  });
  console.log("✅ Diagnostic complete! Check your Gmail inbox.");
  return emailSuccess;
}

/**
 * Convenience test function: Sends a test confirmation pass directly to your logged-in Google email.
 */
function sendTestEmailToMyAddress() {
  var myEmail = Session.getActiveUser().getEmail();
  if (!myEmail || myEmail.indexOf("@") === -1) {
    myEmail = getSecret('PRIMARY_ADMIN_EMAIL', '');
  }
  if (!myEmail) throw new Error("Configure PRIMARY_ADMIN_EMAIL Script Property first.");
  console.log("🧪 Dispatching live test pass to configured admin email...");
  var success = sendRegistrationConfirmationEmail({
    teamId: "SYN-TEST",
    teamName: "SyntheticTestTeam",
    college: "SIMATS Engineering",
    leaderName: "Test Leader",
    leaderEmail: myEmail,
    leaderPhone: "0000000000",
    membersStr: "Member 1 (m1@example.com), Member 2 (m2@example.com)"
  });
  console.log(success ? "✅ Test email dispatched successfully to " + myEmail : "❌ Test email failed.");
  return success;
}

/**
 * Convenience utility: Immediately sweep and send all pending confirmation emails right now!
 */
function manualDispatchAllEmails() {
  console.log("🚀 Starting manual email dispatch sweep...");
  var count = processPendingRegistrationEmails(true);
  console.log("✅ Sweep completed! Dispatched " + count + " email(s).");
  return count;
}

/**
 * ⚡ EMERGENCY INSTANT SEND: Bypasses 5-minute queue and quiet hours to dispatch ALL pending emails right now!
 */
function forceDispatchAllPendingEmails() {
  return manualDispatchAllEmails();
}

// ─── DATE & TIME FORMATTING HELPERS (IST) ────────────────────────────
function formatISTDateTime(date) {
  var d = date || new Date();
  var tz = DEFAULT_TIMEZONE;
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    if (ss && ss.getSpreadsheetTimeZone()) tz = ss.getSpreadsheetTimeZone();
  } catch (e) {}
  return Utilities.formatDate(d, tz, "dd/MM/yyyy, hh:mm:ss a");
}

function parseDateSafe(val) {
  if (!val) return null;
  if (val instanceof Date) return val.getTime();
  
  var str = val.toString().trim();
  if (!str) return null;
  
  // Format 1: YYYY-MM-DD HH:mm:ss or YYYY-MM-DDTHH:mm:ss
  var ymdMatch = str.match(/^(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})[T\s]+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?/i);
  if (ymdMatch) {
    var year = ymdMatch[1];
    var month = ymdMatch[2].length < 2 ? "0" + ymdMatch[2] : ymdMatch[2];
    var day = ymdMatch[3].length < 2 ? "0" + ymdMatch[3] : ymdMatch[3];
    var hours = ymdMatch[4].length < 2 ? "0" + ymdMatch[4] : ymdMatch[4];
    var minutes = ymdMatch[5].length < 2 ? "0" + ymdMatch[5] : ymdMatch[5];
    var seconds = ymdMatch[6] ? (ymdMatch[6].length < 2 ? "0" + ymdMatch[6] : ymdMatch[6]) : "00";
    var isoWithTz = year + "-" + month + "-" + day + "T" + hours + ":" + minutes + ":" + seconds + "+05:30";
    var t = new Date(isoWithTz).getTime();
    if (!isNaN(t)) return t;
  }

  // Format 2: DD/MM/YYYY, HH:mm:ss [AM/PM]
  var dmyMatch = str.match(/^(\d{1,2})[-\/](\d{1,2})[-\/](\d{4})[,\s]+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?\s*(AM|PM)?$/i);
  if (dmyMatch) {
    var day = dmyMatch[1].length < 2 ? "0" + dmyMatch[1] : dmyMatch[1];
    var month = dmyMatch[2].length < 2 ? "0" + dmyMatch[2] : dmyMatch[2];
    var year = dmyMatch[3];
    var hours = parseInt(dmyMatch[4], 10);
    var minutes = dmyMatch[5].length < 2 ? "0" + dmyMatch[5] : dmyMatch[5];
    var seconds = dmyMatch[6] ? (dmyMatch[6].length < 2 ? "0" + dmyMatch[6] : dmyMatch[6]) : "00";
    var ampm = dmyMatch[7] ? dmyMatch[7].toUpperCase() : null;
    
    if (ampm === "PM" && hours < 12) hours += 12;
    if (ampm === "AM" && hours === 12) hours = 0;
    var hhStr = hours < 10 ? "0" + hours : "" + hours;
    
    var isoWithTz = year + "-" + month + "-" + day + "T" + hhStr + ":" + minutes + ":" + seconds + "+05:30";
    var t = new Date(isoWithTz).getTime();
    if (!isNaN(t)) return t;
  }

  // Format 3: Direct Date constructor fallback
  var directParsed = new Date(str).getTime();
  if (!isNaN(directParsed)) return directParsed;

  return null;
}

function isQuietHoursNow() {
  var now = new Date();
  var istStr = Utilities.formatDate(now, DEFAULT_TIMEZONE, "yyyy/MM/dd/HH/mm/ss");
  var hour = parseInt(istStr.split('/')[3], 10);
  // Quiet hours: 10:00 PM (22:00) to 07:59:59 AM (07:59) IST
  return (hour >= 22 || hour < 8);
}

function calculateScheduledEmailDate(date) {
  var now = date || new Date();
  var istStr = Utilities.formatDate(now, DEFAULT_TIMEZONE, "yyyy/MM/dd/HH/mm/ss");
  var parts = istStr.split('/');
  var hour   = parseInt(parts[3], 10);
  
  // Nighttime (10:00 PM to 11:59 PM IST) -> Scheduled for Next Day 08:00 AM IST
  if (hour >= 22) {
    var nextDayStr = Utilities.formatDate(new Date(now.getTime() + 24 * 60 * 60 * 1000), DEFAULT_TIMEZONE, "yyyy-MM-dd");
    return new Date(nextDayStr + "T08:00:00+05:30");
  }
  // Early morning (12:00 AM to 07:59 AM IST) -> Scheduled for Same Day 08:00 AM IST
  if (hour < 8) {
    var todayStr = Utilities.formatDate(now, DEFAULT_TIMEZONE, "yyyy-MM-dd");
    return new Date(todayStr + "T08:00:00+05:30");
  }
  
  // Daytime (08:00 AM to 09:59 PM IST) -> 5-Minute Delay
  var candidateDate = new Date(now.getTime() + (5 * 60 * 1000));
  var candidateIstStr = Utilities.formatDate(candidateDate, DEFAULT_TIMEZONE, "yyyy/MM/dd/HH/mm/ss");
  var candidateHour = parseInt(candidateIstStr.split('/')[3], 10);
  
  // If 5 minutes delay pushes into or past 10:00 PM IST -> schedule for Next Day 08:00 AM IST
  if (candidateHour >= 22) {
    var nextDayStr = Utilities.formatDate(new Date(now.getTime() + 24 * 60 * 60 * 1000), DEFAULT_TIMEZONE, "yyyy-MM-dd");
    return new Date(nextDayStr + "T08:00:00+05:30");
  }
  
  return candidateDate;
}

// ─── INTELLIGENT SPREADSHEET RESOLVER ────────────────────────────────
function getSpreadsheet(providedSs) {
  if (providedSs && typeof providedSs.getSheetByName === "function") {
    return providedSs;
  }

  var ss = null;

  // 1. Direct open by exact Master Spreadsheet ID
  try {
    if (CONFIG.SPREADSHEET_ID && CONFIG.SPREADSHEET_ID.length > 10) {
      ss = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);
      if (ss) return ss;
    }
  } catch (e) {
    console.log("openById note: " + e.toString());
  }

  // 1b. Fallback spreadsheet ID if primary is not found
  try {
    if (CONFIG.FALLBACK_SPREADSHEET_ID && CONFIG.FALLBACK_SPREADSHEET_ID.length > 10) {
      ss = SpreadsheetApp.openById(CONFIG.FALLBACK_SPREADSHEET_ID);
      if (ss) return ss;
    }
  } catch (e) {
    console.log("fallback openById note: " + e.toString());
  }

  // 2. Try active bound spreadsheet (If script is container-bound via Extensions > Apps Script)
  try {
    var active = SpreadsheetApp.getActiveSpreadsheet();
    if (active && active.getName() && active.getName() !== "Untitled spreadsheet") {
      return active;
    }
  } catch (e) {}

  // 3. Search Drive for file named "registration"
  try {
    var files = DriveApp.getFilesByName(CONFIG.SPREADSHEET_NAME);
    while (files.hasNext()) {
      var file = files.next();
      if (file.getMimeType() === MimeType.GOOGLE_SHEETS) {
        ss = SpreadsheetApp.open(file);
        return ss;
      }
    }
  } catch (e) {}

  return ss;
}

// ─── SMART DYNAMIC COLUMN DETECTOR ───────────────────────────────────
function findRegistrationSheetAndColumnMap(ss) {
  if (!ss) return null;

  var regSheet = null;
  var sheets = ss.getSheets();

  // 1. Find sheet with registration data (ignoring attendance sheet)
  for (var s = 0; s < sheets.length; s++) {
    var sName = sheets[s].getName().toLowerCase();
    if (!sName.includes("attendance") && sheets[s].getLastRow() >= 2) {
      regSheet = sheets[s];
      break;
    }
  }

  // Fallback candidate names
  if (!regSheet) {
    var candidateNames = ["Sheet1", "registration", "Registrations", "Delegates", "Master", "Sheet 1"];
    for (var n = 0; n < candidateNames.length; n++) {
      var target = ss.getSheetByName(candidateNames[n]);
      if (target) {
        regSheet = target;
        break;
      }
    }
  }

  if (!regSheet && sheets.length > 0) {
    regSheet = sheets[0];
  }

  if (!regSheet) return null;

  var numCols = Math.max(1, regSheet.getLastColumn());
  var headerValues = regSheet.getRange(1, 1, 1, numCols).getValues()[0];
  var colMap = {};

  function cleanKey(str) {
    return String(str || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  }

  headerValues.forEach(function(header, idx) {
    var k = cleanKey(header);
    if (k.includes("teamid") || k.includes("passid") || k.includes("ticketid") || (k === "id" && colMap.teamId === undefined)) {
      if (colMap.teamId === undefined) colMap.teamId = idx;
    } else if (k.includes("teamname") || (k === "team" && colMap.teamName === undefined)) {
      if (colMap.teamName === undefined) colMap.teamName = idx;
    } else if (k.includes("timestamp") || k.includes("regtime") || k === "date") {
      if (colMap.timestamp === undefined) colMap.timestamp = idx;
    } else if (k.includes("college") || k.includes("institution") || k.includes("institute") || k.includes("university")) {
      if (colMap.college === undefined) colMap.college = idx;
    } else if (k.includes("collegetype") || k.includes("registrationtype") || k === "regtype" || k === "type") {
      if (colMap.collegeType === undefined) colMap.collegeType = idx;
    } else if (k.includes("track") || k.includes("workshoptrack")) {
      if (colMap.track === undefined) colMap.track = idx;
    } else if (k.includes("category")) {
      if (colMap.category === undefined) colMap.category = idx;
    } else if (k.includes("teamleadername") || k.includes("leadername") || k.includes("leadname")) {
      if (colMap.leaderName === undefined) colMap.leaderName = idx;
    } else if (k.includes("teamleadermail") || k.includes("teamleaderemail") || k.includes("leadermail") || k.includes("leaderemail")) {
      if (colMap.leaderEmail === undefined) colMap.leaderEmail = idx;
    } else if (k.includes("teamleadermobile") || k.includes("teamleaderphone") || k.includes("leadermobile") || k.includes("leaderphone")) {
      if (colMap.leaderMobile === undefined) colMap.leaderMobile = idx;
    } else if (k.includes("leaderdesignation") || k.includes("leaderyear") || k.includes("leaderrole")) {
      if (colMap.leaderDesignation === undefined) colMap.leaderDesignation = idx;
    } else if (k.includes("member1name") || k.includes("member2name") || (k.includes("member1") && !k.includes("mail") && !k.includes("mob"))) {
      if (colMap.member1Name === undefined) colMap.member1Name = idx;
    } else if (k.includes("member1mail") || k.includes("member1email") || k.includes("member2mail")) {
      if (colMap.member1Email === undefined) colMap.member1Email = idx;
    } else if (k.includes("member1mobile") || k.includes("member1phone") || k.includes("member2mobile")) {
      if (colMap.member1Mobile === undefined) colMap.member1Mobile = idx;
    } else if (k.includes("member1desig") || k.includes("member1year") || k.includes("member2year")) {
      if (colMap.member1Designation === undefined) colMap.member1Designation = idx;
    } else if (k.includes("member2name") || k.includes("member3name")) {
      if (colMap.member2Name === undefined) colMap.member2Name = idx;
    } else if (k.includes("member2mail") || k.includes("member2email") || k.includes("member3mail")) {
      if (colMap.member2Email === undefined) colMap.member2Email = idx;
    } else if (k.includes("member2mobile") || k.includes("member2phone") || k.includes("member3mobile")) {
      if (colMap.member2Mobile === undefined) colMap.member2Mobile = idx;
    } else if (k.includes("member3name") || k.includes("member4name")) {
      if (colMap.member3Name === undefined) colMap.member3Name = idx;
    } else if (k.includes("member3mail") || k.includes("member3email") || k.includes("member4mail")) {
      if (colMap.member3Email === undefined) colMap.member3Email = idx;
    } else if (k.includes("member3mobile") || k.includes("member3phone") || k.includes("member4mobile")) {
      if (colMap.member3Mobile === undefined) colMap.member3Mobile = idx;
    } else if (k.includes("totalmember") || k.includes("headcount") || k.includes("membercount")) {
      if (colMap.memberCount === undefined) colMap.memberCount = idx;
    } else if (k.includes("totalfee") || k.includes("feepaid") || k.includes("fee") || k.includes("amount")) {
      if (colMap.totalFee === undefined) colMap.totalFee = idx;
    } else if (k.includes("utr") || k.includes("txnid") || k.includes("upiref") || k.includes("transaction")) {
      if (colMap.txnId === undefined) colMap.txnId = idx;
    } else if (k.includes("receipt") || k.includes("screenshot") || k.includes("paymentreceipt")) {
      if (colMap.receiptUrl === undefined) colMap.receiptUrl = idx;
    } else if (k.includes("attendancestatus") || k.includes("attendance") || k.includes("checkinstatus")) {
      if (colMap.attendanceStatus === undefined) colMap.attendanceStatus = idx;
    } else if (k.includes("checkintimestamp") || k.includes("checkintime")) {
      if (colMap.checkinTime === undefined) colMap.checkinTime = idx;
    } else if (k.includes("verifiedby") || k.includes("verifier")) {
      if (colMap.verifiedBy === undefined) colMap.verifiedBy = idx;
    }
  });

  // Precise Fallbacks mapped to your specific sheet schema:
  // Col A(0): Team ID, Col B(1): Timestamp, Col C(2): Team Name, Col D(3): College,
  // Col E(4): Team Leader Name, Col F(5): Team Leader Mail, Col G(6): Team Leader Mobile,
  // Col H(7): Member 1 Name, Col I(8): Member 1 Mail, Col J(9): Member 1 Mobile
  if (colMap.teamId === undefined) colMap.teamId = 0;
  if (colMap.timestamp === undefined) colMap.timestamp = 1;
  if (colMap.teamName === undefined) colMap.teamName = 2;
  if (colMap.college === undefined) colMap.college = 3;
  if (colMap.leaderName === undefined) colMap.leaderName = 4;
  if (colMap.leaderEmail === undefined) colMap.leaderEmail = 5;
  if (colMap.leaderMobile === undefined) colMap.leaderMobile = 6;
  if (colMap.member1Name === undefined && headerValues.length > 7) colMap.member1Name = 7;
  if (colMap.member1Email === undefined && headerValues.length > 8) colMap.member1Email = 8;
  if (colMap.member1Mobile === undefined && headerValues.length > 9) colMap.member1Mobile = 9;
  if (colMap.member2Name === undefined && headerValues.length > 10) colMap.member2Name = 10;
  if (colMap.member2Email === undefined && headerValues.length > 11) colMap.member2Email = 11;
  if (colMap.member2Mobile === undefined && headerValues.length > 12) colMap.member2Mobile = 12;

  return { sheet: regSheet, colMap: colMap, headers: headerValues };
}

// ─── SHEET HEADER MAPPING FOR LEGACY TEMPLATES ───────────────────────
function getHeaderMap(headers) {
  var map = {
    teamId: -1,
    timestamp: -1,
    teamName: -1,
    leaderName: -1,
    leaderEmail: -1,
    leaderPhone: -1,
    m1Name: -1,
    m1Mail: -1,
    m1Phone: -1,
    m2Name: -1,
    m2Mail: -1,
    m2Phone: -1,
    m3Name: -1,
    m3Mail: -1,
    m3Phone: -1,
    regType: -1,
    regNumber: -1,
    transactionId: -1,
    attachmentLink: -1,
    scheduledEmailTime: -1,
    confirmationEmailStatus: -1,
    status: -1,
    checkInTime: -1,
    emailSentTime: -1,
    members: -1,
    college: -1,
    accessCode: -1
  };
  
  if (!headers || headers.length === 0) return map;
  
  for (var c = 0; c < headers.length; c++) {
    var h = (headers[c] || "").toString().toLowerCase().trim().replace(/[^a-z0-9]/g, '');
    if (h === 'teamid' || h === 'id' || h === 'ticketid' || h === 'passid') map.teamId = c;
    else if (h === 'timestamp' || h === 'registeredtime' || h === 'date') map.timestamp = c;
    else if (h === 'teamname' || h === 'team') map.teamName = c;
    else if (h === 'teamleadername' || h === 'leadername' || h === 'leader') map.leaderName = c;
    else if (h === 'teamleadermail' || h === 'leadermail' || h === 'leaderemail' || h === 'email') map.leaderEmail = c;
    else if (h === 'teamleadermobile' || h === 'leadermobile' || h === 'leaderphone' || h === 'phone') map.leaderPhone = c;
    else if (h === 'member1name') map.m1Name = c;
    else if (h === 'member1mail' || h === 'member1email') map.m1Mail = c;
    else if (h === 'member1phone' || h === 'member1mobile') map.m1Phone = c;
    else if (h === 'member2name') map.m2Name = c;
    else if (h === 'member2mail' || h === 'member2email') map.m2Mail = c;
    else if (h === 'member2phone' || h === 'member2mobile') map.m2Phone = c;
    else if (h === 'member3name') map.m3Name = c;
    else if (h === 'member3mail' || h === 'member3email') map.m3Mail = c;
    else if (h === 'member3phone' || h === 'member3mobile') map.m3Phone = c;
    else if (h === 'registrationtype' || h === 'regtype' || h === 'type') map.regType = c;
    else if (h === 'regnumber' || h === 'internalregno' || h === 'registrationnumber') map.regNumber = c;
    else if (h === 'transactionid' || h === 'txnid' || h === 'paymentid' || h === 'utr') map.transactionId = c;
    else if (h === 'attachmentlink' || h === 'fileurl' || h === 'attachment') map.attachmentLink = c;
    else if (h === 'scheduledemailtime' || h === 'schedtime') map.scheduledEmailTime = c;
    else if (h === 'confirmationemailstatus' || h === 'emailstatus') map.confirmationEmailStatus = c;
    else if (h === 'status' || h === 'checkinstatus' || h === 'eventstate' || h === 'attendancestatus') map.status = c;
    else if (h === 'checkintime' || h === 'checkintimestamp') map.checkInTime = c;
    else if (h === 'emailsenttime' || h === 'senttime') map.emailSentTime = c;
    else if (h === 'members' || h === 'memberroster') map.members = c;
    else if (h === 'college' || h === 'institution') map.college = c;
    else if (h === 'entryref' || h === 'refcode' || h === 'referencecode' || h === 'accesscode' || h === 'entrycode' || h === 'delegateref' || h === 'teampassword') map.accessCode = c;
  }
  
  return map;
}

/**
 * Setup Headers for Registrations Sheet (26 Complete Master Columns)
 */
function setupRegistrationHeaders(sheet) {
  if (!sheet || typeof sheet.getLastRow !== "function") {
    var ss = getSpreadsheet();
    if (!ss) return;
    sheet = getOrCreateSheet(ss, CONFIG.REGISTRATIONS_SHEET);
  }
  if (!sheet) return;

  if (sheet.getLastRow() === 0) {
    var headers = [
      "Team ID", "Timestamp", "Team Name", "College", "Team Leader Name", "Team Leader Mail", "Team Leader Mobile",
      "Member 1 Name", "Member 1 Mail", "Member 1 Mobile",
      "Member 2 Name", "Member 2 Mail", "Member 2 Mobile",
      "Member 3 Name", "Member 3 Mail", "Member 3 Mobile",
      "Registration Type", "Total Fee Paid (INR)", "Transaction ID", "Attachment Link",
      "ScheduledEmailTime", "ConfirmationEmailStatus", "Status", "CheckInTime", "EmailSentTime",
      "Entry Ref"
    ];
    sheet.appendRow(headers);
    sheet.getRange(1, 1, 1, headers.length).setFontWeight("bold").setBackground("#1a103c").setFontColor("#00ffff");
    sheet.setFrozenRows(1);
    Logger.log("✅ Initialized Registrations sheet headers with 26 master columns.");
  }
}

/**
 * Generates a unique 6-character Entry Ref code (CR26-XXXXXX) if the client didn't provide one.
 */
function generateEntryRefCode() {
  var chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  var bytes = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    Utilities.getUuid() + ":" + Utilities.getUuid() + ":" + new Date().getTime(),
    Utilities.Charset.UTF_8
  );
  var code = "";
  for (var i = 0; i < 6; i++) {
    code += chars.charAt(((bytes[i] & 0xff) % chars.length));
  }
  return "CR26-" + code;
}

/**
 * Auto-repairs any misaligned or displaced columns in Sheet1 (e.g. if 'Sent' was written into ScheduledEmailTime)
 */
function repairSheetColumnsAndTimestamps(sheet) {
  try {
    if (!sheet) {
      var ss = getSpreadsheet();
      if (!ss) return 0;
      var meta = findRegistrationSheetAndColumnMap(ss);
      sheet = (meta && meta.sheet) ? meta.sheet : ss.getSheetByName(CONFIG.REGISTRATIONS_SHEET);
    }
    if (!sheet || sheet.getLastRow() <= 1) return 0;

    var numCols = Math.max(25, sheet.getLastColumn());
    var data = sheet.getRange(1, 1, sheet.getLastRow(), numCols).getValues();
    var headers = data[0];
    var headerMap = getHeaderMap(headers);

    var colSched = headerMap.scheduledEmailTime !== -1 ? headerMap.scheduledEmailTime : 20; // Col U
    var colEmailStatus = headerMap.confirmationEmailStatus !== -1 ? headerMap.confirmationEmailStatus : 21; // Col V
    var colStatus = headerMap.status !== -1 ? headerMap.status : 22; // Col W
    var colSentTime = headerMap.emailSentTime !== -1 ? headerMap.emailSentTime : 24; // Col Y
    var colTimestamp = headerMap.timestamp !== -1 ? headerMap.timestamp : 1; // Col B

    var updates = 0;

    for (var r = 1; r < data.length; r++) {
      var row = data[r];
      var schedVal = (row[colSched] || "").toString().trim();
      var emailStatusVal = (row[colEmailStatus] || "").toString().trim();
      var statusVal = (row[colStatus] || "").toString().trim();
      var sentTimeVal = (row[colSentTime] || "").toString().trim();
      var regTimeVal = (row[colTimestamp] || "").toString().trim();

      var isSchedCorrupted = (schedVal.toLowerCase() === "sent" || schedVal.toLowerCase() === "pending" || (!schedVal && sentTimeVal));

      if (isSchedCorrupted) {
        var correctedEmailStatus = (schedVal.toLowerCase() === "sent" || sentTimeVal) ? "Sent" : "Pending";
        var origDateMs = parseDateSafe(regTimeVal) || (sentTimeVal ? parseDateSafe(sentTimeVal) : null) || new Date().getTime();
        var reconstructedSched = formatISTDateTime(calculateScheduledEmailDate(new Date(origDateMs)));

        sheet.getRange(r + 1, colSched + 1).setValue(reconstructedSched);
        sheet.getRange(r + 1, colEmailStatus + 1).setValue(correctedEmailStatus);
        if (!statusVal || statusVal.toLowerCase() === "pending") {
          sheet.getRange(r + 1, colStatus + 1).setValue("Registered");
        }
        updates++;
      } else {
        if (!emailStatusVal && sentTimeVal) {
          sheet.getRange(r + 1, colEmailStatus + 1).setValue("Sent");
          updates++;
        }
        if (!statusVal) {
          sheet.getRange(r + 1, colStatus + 1).setValue("Registered");
          updates++;
        }
      }
    }

    if (updates > 0) {
      
      console.log("🛠️ Repaired " + updates + " row column misalignment(s) in Sheet1.");
    }
    return updates;
  } catch (err) {
    console.log("Repair note: " + err.toString());
    return 0;
  }
}

/**
 * Setup Headers for Attendance Sheet (16 Complete Columns)
 */
function setupAttendanceHeaders(sheet) {
  if (!sheet || typeof sheet.getLastRow !== "function") {
    var ss = getSpreadsheet();
    if (!ss) return;
    sheet = getOrCreateSheet(ss, CONFIG.ATTENDANCE_SHEET);
  }
  if (!sheet) return;

  if (sheet.getLastRow() === 0) {
    var headers = [
      "Check-in Timestamp", "Pass ID", "Team Name", "Leader Name", "Leader Email", "Leader Mobile",
      "Member 2 Name", "Member 3 Name", "Member 4 Name", "Present Headcount",
      "College / Institution", "Category", "Total Fee Paid", "UPI Ref / UTR",
      "Verified By Organizer", "Certificate Eligibility"
    ];
    sheet.appendRow(headers);
    sheet.getRange(1, 1, 1, headers.length).setFontWeight("bold").setBackground("#06281e").setFontColor("#10b981");
    sheet.setFrozenRows(1);
    Logger.log("✅ Initialized Attendance sheet headers with 16 columns.");
  }
}

/**
 * Setup Headers for Evaluations Sheet (15 Comprehensive Columns)
 */
function setupEvaluationHeaders(sheet) {
  if (!sheet || typeof sheet.getLastRow !== "function") {
    var ss = getSpreadsheet();
    if (!ss) return;
    sheet = getOrCreateSheet(ss, CONFIG.EVALUATIONS_SHEET || "Evaluations_CRISPR26");
  }
  if (!sheet) return;

  if (sheet.getLastRow() === 0) {
    var headers = [
      "Evaluation Timestamp", "Pass ID", "Team Name", "College / Institution", "Track",
      "Team Leader", "Judge ID", "Judge Name",
      "Innovation (25)", "Technical Depth (25)", "Execution (25)", "Defense & Q&A (25)",
      "Total Score (100)", "Quick Tags", "Feedback Notes", "Round", "Leader Email"
    ];
    sheet.appendRow(headers);
    sheet.getRange(1, 1, 1, headers.length).setFontWeight("bold").setBackground("#1e1b4b").setFontColor("#818cf8");
    sheet.setFrozenRows(1);
    Logger.log("✅ Initialized Evaluations sheet headers with 17 columns.");
  }
}

/**
 * Setup Headers for Round 1, Round 2, Round 3 Sheets (Exact 10 Columns Matching Screenshots)
 * Columns: team id | team name | team leader name | team leader mail | judge1 | judge2 | judge3 | judge4 | judge5 | avg of judge marks
 */
function setupRoundSheetHeaders(sheet, roundName) {
  if (!sheet || typeof sheet.getLastRow !== "function") return;
  if (sheet.getLastRow() === 0) {
    var headers = [
      "team id",
      "team name",
      "team leader name",
      "team leader mail",
      "judge1",
      "judge2",
      "judge3",
      "judge4",
      "judge5",
      "avg of judge marks"
    ];
    sheet.appendRow(headers);
    sheet.getRange(1, 1, 1, 9).setFontWeight("bold").setBackground("#0f172a").setFontColor("#38bdf8");
    sheet.getRange(1, 10).setFontWeight("bold").setBackground("#064e3b").setFontColor("#34d399");
    sheet.setFrozenRows(1);
    try {
      sheet.setColumnWidth(1, 120);
      sheet.setColumnWidth(2, 220);
      sheet.setColumnWidth(3, 160);
      sheet.setColumnWidth(4, 200);
      sheet.setColumnWidth(5, 75);
      sheet.setColumnWidth(6, 75);
      sheet.setColumnWidth(7, 75);
      sheet.setColumnWidth(8, 75);
      sheet.setColumnWidth(9, 75);
      sheet.setColumnWidth(10, 150);
    } catch (e) {}
    Logger.log("✅ Initialized " + (roundName || "Round") + " sheet with exact 10 columns.");
  }
}

/**
 * Setup Headers for Final_Summary Sheet (Exact 9 Columns Matching Screenshots)
 * Columns: team id | team name | team leader name | team leader mail | Round 1 Avg | Round 2 Avg | Round 3 Avg | Final Weighted Score | Status
 */
function setupFinalSummaryHeaders(sheet) {
  if (!sheet || typeof sheet.getLastRow !== "function") return;
  if (sheet.getLastRow() === 0) {
    var headers = [
      "team id",
      "team name",
      "team leader name",
      "team leader mail",
      "Round 1 Avg",
      "Round 2 Avg",
      "Round 3 Avg",
      "Final Weighted Score",
      "Status"
    ];
    sheet.appendRow(headers);
    sheet.getRange(1, 1, 1, 7).setFontWeight("bold").setBackground("#0f172a").setFontColor("#38bdf8");
    sheet.getRange(1, 8).setFontWeight("bold").setBackground("#064e3b").setFontColor("#34d399");
    sheet.getRange(1, 9).setFontWeight("bold").setBackground("#0f172a").setFontColor("#38bdf8");
    sheet.setFrozenRows(1);
    try {
      sheet.setColumnWidth(1, 120);
      sheet.setColumnWidth(2, 220);
      sheet.setColumnWidth(3, 160);
      sheet.setColumnWidth(4, 200);
      sheet.setColumnWidth(5, 110);
      sheet.setColumnWidth(6, 110);
      sheet.setColumnWidth(7, 110);
      sheet.setColumnWidth(8, 160);
      sheet.setColumnWidth(9, 160);
    } catch (e) {}
    Logger.log("✅ Initialized Final_Summary sheet with exact 9 columns.");
  }
}

/**
 * Synchronizes an evaluation entry directly into the target Round Sheet and Final_Summary Sheet.
 * Enforces strict descending sort by 'avg of judge marks' and 'Final Weighted Score'.
 */
function syncRoundAndSummarySheets(ss, round, teamId, teamName, leaderName, leaderMail, judgeId, totalScoreVal) {
  if (!ss) return;
  if (round !== "Round 1" && round !== "Round 2" && round !== "Round 3") round = "Round 1";
  
  // 1. Sync Active Round Sheet
  var roundSheet = getOrCreateSheet(ss, round);
  setupRoundSheetHeaders(roundSheet, round);
  
  var rRows = roundSheet.getDataRange().getValues();
  var targetRowIdx = -1;
  var existingRowData = null;
  
  for (var i = 1; i < rRows.length; i++) {
    if (String(rRows[i][0] || "").trim().toUpperCase() === teamId.toUpperCase()) {
      targetRowIdx = i + 1; // 1-based index in sheet
      existingRowData = rRows[i];
      break;
    }
  }
  
  // Determine judge slot (1 to 5)
  var slotIndex = -1;
  var numMatch = String(judgeId || "").match(/\d+/);
  if (numMatch) {
    var n = parseInt(numMatch[0], 10);
    if (n >= 1 && n <= 5) {
      slotIndex = n - 1; // 0-based: 0 -> judge1, 1 -> judge2, etc.
    }
  }
  
  if (targetRowIdx > 0 && existingRowData) {
    // Existing team in Round sheet: update judge score
    if (slotIndex < 0 || (existingRowData[4 + slotIndex] !== "" && existingRowData[4 + slotIndex] !== null)) {
      var openSlot = -1;
      for (var s = 0; s < 5; s++) {
        if (existingRowData[4 + s] === "" || existingRowData[4 + s] === null || existingRowData[4 + s] === undefined) {
          openSlot = s;
          break;
        }
      }
      slotIndex = (openSlot >= 0) ? openSlot : (slotIndex >= 0 ? slotIndex : 0);
    }
    
    var judgeCol = 5 + slotIndex; // 1-based column (col 5 = judge1)
    roundSheet.getRange(targetRowIdx, judgeCol).setValue(totalScoreVal);
    
    if (leaderMail && (!existingRowData[3] || existingRowData[3] === "")) {
      roundSheet.getRange(targetRowIdx, 4).setValue(leaderMail);
    }
    if (teamName && (!existingRowData[1] || existingRowData[1] === "")) {
      roundSheet.getRange(targetRowIdx, 2).setValue(teamName);
    }
    if (leaderName && (!existingRowData[2] || existingRowData[2] === "")) {
      roundSheet.getRange(targetRowIdx, 3).setValue(leaderName);
    }
    
    // Recompute average across filled judge columns (5 to 9)
    var updatedVals = roundSheet.getRange(targetRowIdx, 5, 1, 5).getValues()[0];
    var sum = 0, count = 0;
    for (var j = 0; j < 5; j++) {
      var val = parseFloat(updatedVals[j]);
      if (!isNaN(val) && val > 0) {
        sum += val;
        count++;
      }
    }
    var avg = count > 0 ? (Math.round((sum / count) * 10) / 10) : totalScoreVal;
    var avgCell = roundSheet.getRange(targetRowIdx, 10);
    avgCell.setValue(avg).setFontWeight("bold").setFontColor("#059669");
    
  } else {
    // New team in Round sheet
    if (slotIndex < 0) slotIndex = 0;
    var judgeScores = ["", "", "", "", ""];
    judgeScores[slotIndex] = totalScoreVal;
    
    var newRow = [
      teamId,
      teamName,
      leaderName,
      leaderMail,
      judgeScores[0],
      judgeScores[1],
      judgeScores[2],
      judgeScores[3],
      judgeScores[4],
      totalScoreVal
    ];
    roundSheet.appendRow(newRow);
    var newRowIdx = roundSheet.getLastRow();
    roundSheet.getRange(newRowIdx, 10).setFontWeight("bold").setFontColor("#059669");
  }
  
  // Sort Round Sheet descending by column 10 (avg of judge marks)
  if (roundSheet.getLastRow() > 1) {
    try {
      var numRows = roundSheet.getLastRow() - 1;
      roundSheet.getRange(2, 1, numRows, 10).sort({ column: 10, ascending: false });
    } catch (sErr) {}
  }
  
  // 2. Sync Final_Summary Sheet
  syncFinalSummaryTeam(ss, teamId, teamName, leaderName, leaderMail);
}

/**
 * Recomputes and updates a team's aggregated standings in the Final_Summary sheet.
 */
function syncFinalSummaryTeam(ss, teamId, teamName, leaderName, leaderMail) {
  if (!ss) return;
  var summarySheet = getOrCreateSheet(ss, "Final_Summary");
  setupFinalSummaryHeaders(summarySheet);
  
  var getRoundAvg = function(rName) {
    var s = ss.getSheetByName(rName);
    if (!s || s.getLastRow() <= 1) return null;
    var data = s.getDataRange().getValues();
    for (var i = 1; i < data.length; i++) {
      if (String(data[i][0] || "").trim().toUpperCase() === teamId.toUpperCase()) {
        var val = parseFloat(data[i][9]); // Col 10: avg of judge marks
        return (!isNaN(val)) ? val : null;
      }
    }
    return null;
  };
  
  var r1Avg = getRoundAvg("Round 1");
  var r2Avg = getRoundAvg("Round 2");
  var r3Avg = getRoundAvg("Round 3");
  
  var completed = [];
  if (r1Avg !== null) completed.push(r1Avg);
  if (r2Avg !== null) completed.push(r2Avg);
  if (r3Avg !== null) completed.push(r3Avg);
  
  var finalScore = 0;
  if (completed.length > 0) {
    var sum = 0;
    for (var k = 0; k < completed.length; k++) sum += completed[k];
    finalScore = Math.round((sum / completed.length) * 10) / 10;
  }
  
  var status = "Pending";
  if (completed.length === 3) {
    status = "Complete (All Rounds)";
  } else if (completed.length >= 1) {
    status = "In Progress";
  }
  
  var sumRows = summarySheet.getDataRange().getValues();
  var foundRowIdx = -1;
  for (var m = 1; m < sumRows.length; m++) {
    if (String(sumRows[m][0] || "").trim().toUpperCase() === teamId.toUpperCase()) {
      foundRowIdx = m + 1;
      break;
    }
  }
  
  if (foundRowIdx > 0) {
    if (teamName) summarySheet.getRange(foundRowIdx, 2).setValue(teamName);
    if (leaderName) summarySheet.getRange(foundRowIdx, 3).setValue(leaderName);
    if (leaderMail) summarySheet.getRange(foundRowIdx, 4).setValue(leaderMail);
    summarySheet.getRange(foundRowIdx, 5).setValue(r1Avg !== null ? r1Avg : "");
    summarySheet.getRange(foundRowIdx, 6).setValue(r2Avg !== null ? r2Avg : "");
    summarySheet.getRange(foundRowIdx, 7).setValue(r3Avg !== null ? r3Avg : "");
    summarySheet.getRange(foundRowIdx, 8).setValue(finalScore).setFontWeight("bold").setFontColor("#059669");
    summarySheet.getRange(foundRowIdx, 9).setValue(status);
  } else {
    var sumRow = [
      teamId,
      teamName,
      leaderName,
      leaderMail,
      r1Avg !== null ? r1Avg : "",
      r2Avg !== null ? r2Avg : "",
      r3Avg !== null ? r3Avg : "",
      finalScore,
      status
    ];
    summarySheet.appendRow(sumRow);
    var newSumRowIdx = summarySheet.getLastRow();
    summarySheet.getRange(newSumRowIdx, 8).setFontWeight("bold").setFontColor("#059669");
  }
  
  // Sort Final_Summary descending by Column 8 (Final Weighted Score)
  if (summarySheet.getLastRow() > 1) {
    try {
      var numSumRows = summarySheet.getLastRow() - 1;
      summarySheet.getRange(2, 1, numSumRows, 9).sort({ column: 8, ascending: false });
    } catch (sumSortErr) {}
  }
}

/**
 * Re-reads all evaluations from Evaluations_CRISPR26 and recalculates Round 1, Round 2, Round 3, and Final_Summary.
 */
function recalculateAllRoundsAndSummary(ss) {
  ss = getSpreadsheet(ss);
  if (!ss) return { status: "error", message: "Spreadsheet not found" };
  
  var evalSheet = ss.getSheetByName(CONFIG.EVALUATIONS_SHEET || "Evaluations_CRISPR26");
  if (!evalSheet || evalSheet.getLastRow() <= 1) {
    return { status: "empty", message: "No evaluations recorded yet in Evaluations sheet." };
  }
  
  // Reset headers for Round 1, Round 2, Round 3, Final_Summary
  var r1Sheet = getOrCreateSheet(ss, "Round 1");
  r1Sheet.clear();
  setupRoundSheetHeaders(r1Sheet, "Round 1");
  
  var r2Sheet = getOrCreateSheet(ss, "Round 2");
  r2Sheet.clear();
  setupRoundSheetHeaders(r2Sheet, "Round 2");
  
  var r3Sheet = getOrCreateSheet(ss, "Round 3");
  r3Sheet.clear();
  setupRoundSheetHeaders(r3Sheet, "Round 3");
  
  var sumSheet = getOrCreateSheet(ss, "Final_Summary");
  sumSheet.clear();
  setupFinalSummaryHeaders(sumSheet);
  
  var evalValues = evalSheet.getDataRange().getValues();
  for (var i = 1; i < evalValues.length; i++) {
    var row = evalValues[i];
    var teamId = String(row[1] || "").trim().toUpperCase();
    if (!teamId) continue;
    var teamName = String(row[2] || "");
    var leaderName = String(row[5] || "");
    var judgeId = String(row[6] || "");
    var totalScore = parseFloat(row[12]) || 0;
    var round = String(row[15] || "Round 1").trim();
    var leaderMail = String(row[16] || "").trim();
    
    syncRoundAndSummarySheets(ss, round, teamId, teamName, leaderName, leaderMail, judgeId, totalScore);
  }

  // ⚡ Final sorting sweep: guarantee strict descending order on all 4 sheets
  [r1Sheet, r2Sheet, r3Sheet].forEach(function(s) {
    if (s && s.getLastRow() > 1) {
      try {
        s.getRange(2, 1, s.getLastRow() - 1, 10).sort({ column: 10, ascending: false });
      } catch (err) {}
    }
  });

  if (sumSheet && sumSheet.getLastRow() > 1) {
    try {
      sumSheet.getRange(2, 1, sumSheet.getLastRow() - 1, 9).sort({ column: 8, ascending: false });
    } catch (err) {}
  }
  
  return { status: "success", message: "Successfully recalculated Round 1, Round 2, Round 3, and Final_Summary in strict descending order!" };
}

/**
 * Custom Menu for Google Sheets Console
 */
function onOpen(e) {
  try {
    var ui = SpreadsheetApp.getUi();
    ui.createMenu('🚀 TeamEval Console')
      .addItem('⚡ Recalculate 3 Rounds & Final Summary', 'menuRecalculateRounds')
      .addItem('🎨 Setup & Format Round Sheets', 'menuFormatRoundSheets')
      .addSeparator()
      .addItem('📋 View Active API Endpoint & Webhook', 'menuShowApiInfo')
      .addToUi();
  } catch (err) {
    Logger.log("onOpen UI skipped (standalone execution): " + err.toString());
  }
}

function menuRecalculateRounds() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var res = recalculateAllRoundsAndSummary(ss);
  SpreadsheetApp.getUi().alert("TeamEval Console", res.message, SpreadsheetApp.getUi().ButtonSet.OK);
}

function menuFormatRoundSheets() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) ss = getSpreadsheet();
  if (ss) {
    setupRoundSheetHeaders(getOrCreateSheet(ss, "Round 1"), "Round 1");
    setupRoundSheetHeaders(getOrCreateSheet(ss, "Round 2"), "Round 2");
    setupRoundSheetHeaders(getOrCreateSheet(ss, "Round 3"), "Round 3");
    setupFinalSummaryHeaders(getOrCreateSheet(ss, "Final_Summary"));
    SpreadsheetApp.getUi().alert("TeamEval Console", "Round 1, Round 2, Round 3, and Final_Summary sheets initialized and formatted with exact column schema!", SpreadsheetApp.getUi().ButtonSet.OK);
  }
}

function menuShowApiInfo() {
  var msg = "CRISPR '26 JURY BACKEND ACTIVE\n\n" +
            "• Active Web App URL: " + CONFIG.ACTIVE_WEB_APP_URL + "\n" +
            "• Master Spreadsheet ID: " + CONFIG.SPREADSHEET_ID + "\n" +
            "• Multi-Round Engine: Round 1 | Round 2 | Round 3 | Final_Summary\n" +
            "• Mode: Production High-Concurrency (20+ Evaluators)";
  SpreadsheetApp.getUi().alert("API & Deployment Information", msg, SpreadsheetApp.getUi().ButtonSet.OK);
}

/**
 * Setup Headers and seed Evaluators Database Sheet (10 Columns)
 */
function setupEvaluatorHeaders(sheet) {
  if (!sheet || typeof sheet.getLastRow !== "function") {
    var ss = getSpreadsheet();
    if (!ss) return;
    sheet = getOrCreateSheet(ss, CONFIG.EVALUATORS_SHEET || "Evaluators_CRISPR26");
  }
  if (!sheet) return;

  if (sheet.getLastRow() === 0) {
    var headers = [
      "Evaluator ID", "Full Name", "Role / Designation", "Department / Organization",
      "Assigned Track", "PIN / Password", "Status", "Avatar", "Created At", "Updated At"
    ];
    sheet.appendRow(headers);
    sheet.getRange(1, 1, 1, headers.length).setFontWeight("bold").setBackground("#0f172a").setFontColor("#38bdf8");
    sheet.setFrozenRows(1);

    var now = formatISTDateTime(new Date());
    var seedJudges = [
      ["JURY-CHIEF", "Dr. Ieshita Pan", "Chief Jury Head & HOD", "Dept. of Medical Biotechnology", "All Tracks / Cross-Domain", "RESET_REQUIRED", "REVOKED", "🎓", now, now],
      ["JURY-01", "Dr. Sathya A B", "Faculty Evaluator", "Dept. of Medical Biotechnology", "CRISPR-Cas9 Fundamentals & Molecular Biology", "RESET_REQUIRED", "REVOKED", "🧬", now, now],
      ["JURY-02", "Dr. Vijayalakshmi R", "Faculty Evaluator", "Dept. of Medical Biotechnology", "Guide RNA (gRNA) Design & Target Selection", "RESET_REQUIRED", "REVOKED", "✂️", now, now],
      ["JURY-03", "Dr. I. Praveen Kumar", "Faculty Evaluator", "Dept. of Medical Biotechnology", "In Silico CRISPR Bioinformatics & Off-Target Screening", "RESET_REQUIRED", "REVOKED", "💻", now, now],
      ["JURY-04", "Dr. Ashley George Thomas", "Faculty Evaluator", "Dept. of Medical Biotechnology", "Base Editing & Prime Editing Next-Gen Technologies", "RESET_REQUIRED", "REVOKED", "🧪", now, now],
      ["JURY-05", "Dr. S. Moogambigai", "Faculty Evaluator", "Dept. of Medical Biotechnology", "Clinical Therapeutics, Gene Therapy & Diagnostics", "RESET_REQUIRED", "REVOKED", "🔬", now, now],
      ["JURY-GUEST", "External / Industry Judge", "Visiting Industry Evaluator", "IET Technical Council", "All Tracks / Cross-Domain", "RESET_REQUIRED", "REVOKED", "⚖️", now, now]
    ];

    for (var i = 0; i < seedJudges.length; i++) {
      sheet.appendRow(seedJudges[i]);
    }

    Logger.log("✅ Initialized Evaluators sheet with headers and " + seedJudges.length + " default evaluators.");
  }
}

function setupSheetHeaders() {
  var ss = getSpreadsheet();
  if (!ss) return;
  var regSheet = getOrCreateSheet(ss, CONFIG.REGISTRATIONS_SHEET);
  setupRegistrationHeaders(regSheet);
  var attSheet = getOrCreateSheet(ss, CONFIG.ATTENDANCE_SHEET);
  setupAttendanceHeaders(attSheet);
  var evalSheet = getOrCreateSheet(ss, CONFIG.EVALUATIONS_SHEET);
  setupEvaluationHeaders(evalSheet);
  var evalUserSheet = getOrCreateSheet(ss, CONFIG.EVALUATORS_SHEET);
  setupEvaluatorHeaders(evalUserSheet);
}

function getOrCreateSheet(ss, name) {
  if (!ss || typeof ss.getSheetByName !== "function") {
    ss = getSpreadsheet();
  }
  if (!ss) return null;
  if (!name) name = CONFIG.REGISTRATIONS_SHEET;

  var sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
  }
  return sheet;
}

/**
 * Generates a high-entropy, cryptographically secure Team ID (e.g. SYN26-8K7Q-9W2M).
 */
function generateUniqueTeamId(sheet) {
  var charset = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
  var generateCandidate = function() {
    var bytes = Utilities.computeDigest(
      Utilities.DigestAlgorithm.SHA_256,
      Utilities.getUuid() + ":" + Utilities.getUuid() + ":" + new Date().getTime(),
      Utilities.Charset.UTF_8
    );
    var p1 = "";
    var p2 = "";
    for (var i = 0; i < 4; i++) {
      p1 += charset.charAt(((bytes[i] & 0xff) % charset.length));
      p2 += charset.charAt(((bytes[i + 4] & 0xff) % charset.length));
    }
    return "SYN26-" + p1 + "-" + p2;
  };

  var candidate = generateCandidate();
  if (sheet) {
    var rows = sheet.getDataRange().getValues();
    if (rows.length > 1) {
      var headerMap = getHeaderMap(rows[0]);
      if (headerMap.teamId !== -1) {
        var existing = {};
        for (var r = 1; r < rows.length; r++) {
          var val = rows[r][headerMap.teamId];
          if (val) existing[val.toString().trim().toUpperCase()] = true;
        }
        var attempts = 0;
        while (existing[candidate.toUpperCase()] && attempts < 25) {
          candidate = generateCandidate();
          attempts++;
        }
      }
    }
  }
  return candidate;
}

/**
 * Mask leader email to prevent scraping
 */
function maskEmail(email) {
  if (!email || email.indexOf('@') === -1) return email || '';
  var parts = email.split('@');
  var name = parts[0];
  var domain = parts[1];
  if (name.length <= 2) return name.charAt(0) + '••••@' + domain;
  return name.charAt(0) + '••••' + name.charAt(name.length - 1) + '@' + domain;
}

/**
 * Mask leader mobile number for privacy
 */
function maskPhone(phone) {
  if (!phone) return '';
  var clean = phone.toString().replace(/[^0-9+]/g, '');
  if (clean.length >= 10) {
    return clean.substring(0, clean.length - 6) + ' •••• ' + clean.substring(clean.length - 2);
  }
  return '•••• ••' + clean.slice(-2);
}

/**
 * Generate security checksum fingerprint
 */
function generateSecurityFingerprint(id, email) {
  var raw = (id || '') + ':' + (email || '') + ':SYNORA26_SECRET_SALT';
  var hash = 0;
  for (var i = 0; i < raw.length; i++) {
    var code = raw.charCodeAt(i);
    hash = ((hash << 5) - hash) + code;
    hash |= 0;
  }
  var hex = Math.abs(hash).toString(16).toUpperCase();
  while (hex.length < 8) hex = '0' + hex;
  return 'SEC-SHIELD-' + hex.substring(0, 4) + '-' + hex.substring(4, 8);
}

// ─── CRON TRIGGER MANAGEMENT ─────────────────────────────────────────
function setupAutomatedEmailTrigger() {
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === 'processPendingRegistrationEmails') {
      ScriptApp.deleteTrigger(triggers[i]);
    }
  }
  
  ScriptApp.newTrigger('processPendingRegistrationEmails')
    .timeBased()
    .everyMinutes(1)
    .create();
    
  console.log("✅ Configured single 1-minute recurring cron trigger for processPendingRegistrationEmails");
}

// ─── BACKGROUND QUEUE PROCESSOR: 5-MIN DELAYED EMAILS ────────────────
function processPendingRegistrationEmails(ignoreDelays) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) {
    console.log("Queue is locked by another instance. Skipping this run to prevent duplicate emails.");
    return 0;
  }
  try {
    var ss = getSpreadsheet();
    if (!ss) return 0;
    
    var meta = findRegistrationSheetAndColumnMap(ss);
    var sheet = (meta && meta.sheet) ? meta.sheet : ss.getSheetByName(CONFIG.REGISTRATIONS_SHEET);
    if (!sheet && ss.getSheets().length > 0) sheet = ss.getSheets()[0];
    if (!sheet) return 0;

    // 1. Strict Quiet Hours Check: No emails sent between 10:00 PM and 08:00 AM IST (unless manually forced)
    if (!ignoreDelays && isQuietHoursNow()) {
      console.log("🌙 Quiet Hours Active (10:00 PM - 08:00 AM IST). All pending registration emails are held and will dispatch after 08:00 AM IST.");
      return 0;
    }
    
    var numCols = Math.max(26, sheet.getLastColumn());
    var data = sheet.getRange(1, 1, sheet.getLastRow(), numCols).getValues();
    if (data.length <= 1) return 0;
    
    var headerMap = getHeaderMap(data[0]);
    var nowMs = new Date().getTime();
    var processedCount = 0;
    var MAX_EMAILS_PER_RUN = 15;
    var MAX_RUNTIME_MS = 240000; // Stop cleanly before Apps Script's 6-minute hard kill
    var runStartedMs = nowMs;
    var retryCache = CacheService.getScriptCache();

    var colSched = headerMap.scheduledEmailTime !== -1 ? headerMap.scheduledEmailTime : 20; // Col U (index 20)
    var colEmailStatus = headerMap.confirmationEmailStatus !== -1 ? headerMap.confirmationEmailStatus : 21; // Col V (index 21)
    var colStatus = headerMap.status !== -1 ? headerMap.status : 22; // Col W (index 22)
    var colSentTime = headerMap.emailSentTime !== -1 ? headerMap.emailSentTime : 24; // Col Y (index 24)
    var colTimestamp = headerMap.timestamp !== -1 ? headerMap.timestamp : 1; // Col B (index 1)
    var colAccessCode = headerMap.accessCode !== -1 ? headerMap.accessCode : 25; // Col Z (index 25)
    
    for (var i = 1; i < data.length; i++) {
      if (processedCount >= MAX_EMAILS_PER_RUN || (new Date().getTime() - runStartedMs) >= MAX_RUNTIME_MS) {
        Logger.log("⏸️ Reached batch/runtime budget (" + processedCount + " sent). Remaining rows will continue next run.");
        break;
      }
      var row = data[i];
      if (!row || row.length === 0) continue;
      
      var emailStatus = (row[colEmailStatus] || "").toString().trim().toLowerCase();
      var schedVal = (row[colSched] || "").toString().trim();

      var teamIdForKey = (headerMap.teamId !== -1 && row[headerMap.teamId]) ? row[headerMap.teamId].toString().trim() : ("ROW" + i);
      // Recover stale "Sending" locks older than 10 minutes left behind by killed executions
      if (emailStatus === "sending") {
        var sendingTs = Number(retryCache.get("sending_ts_" + teamIdForKey) || 0);
        if (!sendingTs || (new Date().getTime() - sendingTs) > 600000) {
          sheet.getRange(i + 1, colEmailStatus + 1).setValue("Pending");
          emailStatus = "pending";
        } else {
          continue;
        }
      }
      
      if (emailStatus === "pending") {
        var leaderEmail = (headerMap.leaderEmail !== undefined && headerMap.leaderEmail !== -1 && row[headerMap.leaderEmail]) ? row[headerMap.leaderEmail].toString().trim() : "";
        if (!leaderEmail || leaderEmail.indexOf("@") === -1) {
          for (var c = 0; c < row.length; c++) {
            var cellStr = (row[c] || "").toString().trim();
            if (cellStr && /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(cellStr)) {
              leaderEmail = cellStr;
              break;
            }
          }
        }
        
        var teamName = (headerMap.teamName !== undefined && headerMap.teamName !== -1 && row[headerMap.teamName]) ? row[headerMap.teamName].toString().trim() : "";
        if (!teamName) {
          teamName = (row[2] || row[1] || ("Team " + i)).toString().trim();
        }
        
        var leaderName = (headerMap.leaderName !== undefined && headerMap.leaderName !== -1 && row[headerMap.leaderName]) ? row[headerMap.leaderName].toString().trim() : "";
        if (!leaderName) {
          leaderName = (row[4] || "Team Leader").toString().trim();
        }
        
        var leaderPhone = (headerMap.leaderPhone !== undefined && headerMap.leaderPhone !== -1 && row[headerMap.leaderPhone]) ? row[headerMap.leaderPhone].toString().trim() : "";
        if (!leaderPhone) {
          for (var c = 0; c < row.length; c++) {
            var cellStr = (row[c] || "").toString().trim().replace(/\D/g, '');
            if (cellStr.length === 10 && cellStr !== leaderPhone) {
              leaderPhone = cellStr;
              break;
            }
          }
        }
        
        var teamId = (headerMap.teamId !== -1 && row[headerMap.teamId]) ? row[headerMap.teamId].toString().trim() : "";
        if (!teamId) {
          if (row[0] && row[0].toString().indexOf("SYN") === 0) {
            teamId = row[0].toString().trim();
          } else {
            teamId = "SYN-" + (2600 + i);
          }
        }
        
        var membersList = [];
        if (headerMap.m1Name !== undefined && headerMap.m1Name !== -1 && row[headerMap.m1Name]) membersList.push(row[headerMap.m1Name].toString().trim());
        if (headerMap.m2Name !== undefined && headerMap.m2Name !== -1 && row[headerMap.m2Name]) membersList.push(row[headerMap.m2Name].toString().trim());
        if (headerMap.m3Name !== undefined && headerMap.m3Name !== -1 && row[headerMap.m3Name]) membersList.push(row[headerMap.m3Name].toString().trim());
        
        var membersStr = membersList.length > 0 ? membersList.join(', ') : ((headerMap.members !== undefined && headerMap.members !== -1 && row[headerMap.members]) ? row[headerMap.members].toString().trim() : '');
        var regType = (headerMap.regType !== undefined && headerMap.regType !== -1 && row[headerMap.regType]) ? row[headerMap.regType].toString().trim() : "INTERNAL";
        var college = (regType.toUpperCase() === 'INTERNAL') ? 'SIMATS Engineering' : ((headerMap.college !== undefined && headerMap.college !== -1 && row[headerMap.college]) ? row[headerMap.college].toString().trim() : 'External College');

        var schedTimeVal = row[colSched];
        var schedTimeMs = parseDateSafe(schedTimeVal);
        
        if (!schedTimeMs) {
          var regTimeVal = (headerMap.timestamp !== undefined && headerMap.timestamp !== -1) ? row[headerMap.timestamp] : row[colTimestamp];
          var regTimeMs = parseDateSafe(regTimeVal);
          if (regTimeMs) {
            var schedObj = calculateScheduledEmailDate(new Date(regTimeMs));
            schedTimeMs = schedObj.getTime();
            sheet.getRange(i + 1, colSched + 1).setValue(formatISTDateTime(schedObj));
          } else {
            schedTimeMs = nowMs - 1000;
          }
        }
        
        // Dispatch when scheduled delay elapsed OR when manually forced
        if ((ignoreDelays || (schedTimeMs && nowMs >= schedTimeMs)) && leaderEmail && leaderEmail.indexOf("@") !== -1) {
          var remainingMailQuota = 0;
          // Fail CLOSED on quota check exception so we never spin in error loops
          try { remainingMailQuota = MailApp.getRemainingDailyQuota(); } catch (qErr) { remainingMailQuota = 0; }
          if (remainingMailQuota <= 0) {
            Logger.log("⚠️ Daily MailApp quota exhausted or unavailable (0 left). Pausing queue cleanly.");
            break;
          }
          console.log("⏳ Dispatching confirmation email for Team: " + teamName + " [ID: " + teamId + "] to Team Leader: " + leaderEmail);
          
          // Atomic lock: mark as sending with timestamp for stale-lock recovery
          sheet.getRange(i + 1, colEmailStatus + 1).setValue("Sending");
          try { retryCache.put("sending_ts_" + teamIdForKey, String(new Date().getTime()), 21600); } catch (cErr) {}

          var rowRefCode = (colAccessCode >= 0 && colAccessCode < row.length && row[colAccessCode])
            ? row[colAccessCode].toString().trim().toUpperCase()
            : "";

          var emailSent = sendRegistrationConfirmationEmail({
            teamId: teamId,
            teamName: teamName,
            college: college,
            leaderName: leaderName,
            leaderEmail: leaderEmail,
            leaderPhone: leaderPhone,
            membersStr: membersStr,
            refCode: rowRefCode
          });
          
          if (emailSent) {
            // Update ConfirmationEmailStatus (Col V) to "Sent"
            sheet.getRange(i + 1, colEmailStatus + 1).setValue("Sent");
            try {
              retryCache.remove("sending_ts_" + teamIdForKey);
              retryCache.remove("mail_retry_" + teamIdForKey);
            } catch (cErr) {}
            
            // Record EmailSentTime (Col Y)
            sheet.getRange(i + 1, colSentTime + 1).setValue(formatISTDateTime(new Date()));
            
            // Ensure Status (Col W) remains "Registered"
            var curStatus = (row[colStatus] || "").toString().trim();
            if (!curStatus) {
              sheet.getRange(i + 1, colStatus + 1).setValue("Registered");
            }

            processedCount++;
          } else {
            // Bounded retry counter (dead-letter after 5 failures prevents infinite retry loops)
            var prevRetries = Number(retryCache.get("mail_retry_" + teamIdForKey) || 0) + 1;
            try { retryCache.remove("sending_ts_" + teamIdForKey); } catch (cErr) {}
            if (prevRetries >= 5) {
              sheet.getRange(i + 1, colEmailStatus + 1).setValue("Failed");
              Logger.log("❌ Dead-lettered email for " + teamId + " after " + prevRetries + " failures.");
            } else {
              try { retryCache.put("mail_retry_" + teamIdForKey, String(prevRetries), 21600); } catch (cErr) {}
              sheet.getRange(i + 1, colEmailStatus + 1).setValue("Pending");
            }
          }
        } else if (schedTimeMs && nowMs < schedTimeMs) {
          var remainingSec = Math.round((schedTimeMs - nowMs) / 1000);
          console.log("⏳ Team " + teamName + " [" + teamId + "] email scheduled in " + remainingSec + "s (" + schedTimeVal + ")");
        }
      }
    }
    
    if (processedCount > 0) {
      console.log("✅ Delivered " + processedCount + " scheduled confirmation email(s) strictly to Team Leaders.");
    }
    return processedCount;
  } catch (err) {
    console.log("❌ Error in processPendingRegistrationEmails: " + err.toString());
    return 0;
  } finally {
    lock.releaseLock();
  }
}

// ─── BRANDED EMAIL PASS DISPATCHER ───────────────────────────────────
function sendRegistrationConfirmationEmail(details) {
  try {
    if (!details || typeof details !== 'object' || !details.teamName) {
      var userEmail = Session.getActiveUser().getEmail() || "organizer@example.com";
      details = {
        teamId: "SYN-2601",
        teamName: "Alpha Innovators",
        college: "SIMATS Engineering",
        leaderName: userEmail.split('@')[0] || "Team Leader",
        leaderEmail: userEmail,
        leaderPhone: "9876543210",
        membersStr: "Member 1 (m1@example.com), Member 2 (m2@example.com)",
        refCode: "CR26-AB12CD"
      };
    }
    
    console.log("📨 Preparing confirmation email for Team: " + details.teamName + " -> " + details.leaderEmail);
    
    var subject = "CRISPR '26 Official Entry Pass & Receipt - Team " + details.teamName + " [" + details.teamId + "]";
    var webAppUrl = ACTIVE_WEB_APP_URL;
    var passUrl = webAppUrl + "?action=pass&id=" + encodeURIComponent(details.teamId);
    
    var qrBlob = null;
    var qrBase64 = "";
    var qrEndpoints = [
      "https://quickchart.io/qr?size=350&margin=1&text=" + encodeURIComponent(passUrl),
      "https://api.qrserver.com/v1/create-qr-code/?size=350x350&margin=2&data=" + encodeURIComponent(passUrl)
    ];

    for (var q = 0; q < qrEndpoints.length; q++) {
      try {
        var qrResp = UrlFetchApp.fetch(qrEndpoints[q], { muteHttpExceptions: true });
        if (qrResp.getResponseCode() === 200) {
          qrBlob = qrResp.getBlob().setName("CRISPR26_Pass_" + details.teamId + ".png").setContentType("image/png");
          qrBase64 = Utilities.base64Encode(qrBlob.getBytes());
          break;
        }
      } catch(qrFetchErr) {
        console.warn("QR fetch provider " + q + " error: " + qrFetchErr.toString());
      }
    }

    // Gmail strictly blocks data:image/png;base64 URLs in emails!
    // We MUST use cid:synoraQrPass (inline image attachment) or a direct public https URL.
    var qrPublicUrl = "https://api.qrserver.com/v1/create-qr-code/?size=350x350&margin=2&data=" + encodeURIComponent(passUrl);
    var qrImgSrc = qrBlob ? "cid:synoraQrPass" : qrPublicUrl;
    
    var membersListHtml = "";
    if (details.membersStr) {
      var membersArr = details.membersStr.split(/[,;\n]/);
      var validM = [];
      for (var m = 0; m < membersArr.length; m++) {
        var mText = membersArr[m].trim();
        if (!mText) continue;
        if (/^\d{1,2}\/\d{1,2}\/\d{2,4}/.test(mText)) continue;
        if (/^\d{1,2}:\d{1,2}/.test(mText)) continue;
        if (/^(am|pm|registered|checked-in|submitted|certified|pending|sent|none)$/i.test(mText)) continue;
        validM.push(mText);
      }
      for (var v = 0; v < validM.length; v++) {
        membersListHtml += "<li style='margin-bottom:6px; color:#334155;'><strong>Member " + (v + 1) + ":</strong> " + escapePassHtml_(validM[v]) + "</li>";
      }
    }

    var htmlBody = `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
      </head>
      <body style="margin:0; padding:0; background-color:#f1f5f9; font-family:'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; color:#1e293b;">
        <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#f1f5f9; padding:24px 0;">
          <tr>
            <td align="center">
              <table width="100%" max-width="600" cellpadding="0" cellspacing="0" style="max-width:600px; background-color:#ffffff; border-radius:16px; overflow:hidden; box-shadow:0 10px 25px rgba(0,0,0,0.08); border:1px solid #e2e8f0;">
                
                <!-- HEADER BANNER -->
                <tr>
                  <td style="background: linear-gradient(135deg, #090514 0%, #1e1035 50%, #064e3b 100%); padding: 36px 28px; text-align: center;">
                    <div style="font-size: 13px; font-weight: 700; color: #06b6d4; letter-spacing: 2px; text-transform: uppercase; margin-bottom: 8px;">
                      SIMATS Engineering · Department of Medical Biotechnology
                    </div>
                    <h1 style="margin: 0; font-size: 32px; font-weight: 800; color: #ffffff; letter-spacing: -0.5px;">
                      CRISPR '26
                    </h1>
                    <p style="margin: 8px 0 0 0; font-size: 14px; color: #cbd5e1;">
                      National Level Hands-on Workshop · Sponsored by IET
                    </p>
                  </td>
                </tr>

                <!-- BADGE & GREETING -->
                <tr>
                  <td style="padding: 28px 28px 12px 28px;">
                    <div style="display:inline-block; background-color:#ecfdf5; border:1px solid #a7f3d0; color:#065f46; font-size:12px; font-weight:700; padding:4px 12px; border-radius:9999px; text-transform:uppercase; letter-spacing:0.5px; margin-bottom:16px;">
                      ✅ Registration Verified · ID: ${escapePassHtml_(details.teamId)}
                    </div>
                    <h2 style="margin:0 0 12px 0; font-size:20px; color:#0f172a;">
                      Hello ${escapePassHtml_(details.leaderName)},
                    </h2>
                    <p style="margin:0; font-size:15px; line-height:1.6; color:#475569;">
                      Congratulations! Your team <strong>${escapePassHtml_(details.teamName)}</strong> has been officially confirmed for <strong>CRISPR '26</strong>.
                    </p>
                  </td>
                </tr>

                <!-- QR CODE ENTRY PASS -->
                <tr>
                  <td align="center" style="padding: 12px 28px;">
                    <table width="100%" cellpadding="0" cellspacing="0" style="background: linear-gradient(180deg, #f8fafc 0%, #ffffff 100%); border: 2px solid #06b6d4; border-radius: 16px; padding: 20px; text-align: center; box-shadow: 0 4px 20px rgba(6, 182, 212, 0.12);">
                      <tr>
                        <td align="center">
                          <div style="font-size: 12px; font-weight: 800; color: #0284c7; text-transform: uppercase; letter-spacing: 1.5px; margin-bottom: 4px;">
                            🛡️ OFFICIAL VENUE ENTRY PASS
                          </div>
                          <div style="font-size: 19px; font-weight: 800; color: #0f172a; margin-bottom: 12px;">
                            ${escapePassHtml_(details.teamName)} <span style="color:#0284c7; font-size:15px;">(${escapePassHtml_(details.teamId)})</span>
                          </div>
                          
                          <div style="background: #ffffff; padding: 10px; border-radius: 12px; border: 1px solid #cbd5e1; display: inline-block; box-shadow: 0 4px 15px rgba(0,0,0,0.06); margin-bottom: 10px;">
                            <img src="${escapePassHtml_(qrImgSrc)}" alt="CRISPR 26 Desk QR Pass" width="220" height="220" style="display: block; border-radius: 4px;" />
                          </div>

                          <div style="font-size: 13px; font-weight: 700; color: #059669; letter-spacing: 0.5px;">
                            ✓ SCAN AT REGISTRATION DESK FOR CHECK-IN
                          </div>
                          <div style="margin-top: 8px;">
                            <a href="${escapePassHtml_(passUrl)}" target="_blank" style="display:inline-block; background-color:#0284c7; color:#ffffff; font-size:12px; font-weight:700; text-decoration:none; padding:8px 18px; border-radius:6px;">
                              ⚡ View Live Web Pass & Attendance Status
                            </a>
                          </div>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>

                <!-- DETAILS TABLE -->
                <tr>
                  <td style="padding: 12px 28px;">
                    <table width="100%" cellpadding="0" cellspacing="0" style="background-color: #f8fafc; border-radius: 12px; border: 1px solid #e2e8f0; overflow: hidden;">
                      <tr>
                        <td colspan="2" style="padding: 12px 16px; background-color: #f1f5f9; border-bottom: 1px solid #e2e8f0; font-size: 13px; font-weight: 700; color: #334155; text-transform: uppercase;">
                          📋 Registration Summary
                        </td>
                      </tr>
                      <tr>
                        <td style="padding: 10px 16px; font-size: 13px; color: #64748b; width: 35%; border-bottom: 1px solid #e2e8f0;">Pass ID</td>
                        <td style="padding: 10px 16px; font-size: 13px; font-weight: 700; color: #0284c7; border-bottom: 1px solid #e2e8f0;">${escapePassHtml_(details.teamId)}</td>
                      </tr>
                      ${details.refCode ? `
                      <tr>
                        <td style="padding: 10px 16px; font-size: 13px; color: #64748b; border-bottom: 1px solid #e2e8f0;">Entry Ref</td>
                        <td style="padding: 10px 16px; font-size: 13px; font-weight: 600; color: #334155; font-family: monospace; letter-spacing: 0.5px; border-bottom: 1px solid #e2e8f0;">${escapePassHtml_(details.refCode)}</td>
                      </tr>
                      ` : ''}
                      <tr>
                        <td style="padding: 10px 16px; font-size: 13px; color: #64748b; border-bottom: 1px solid #e2e8f0;">Team Name</td>
                        <td style="padding: 10px 16px; font-size: 13px; font-weight: 600; color: #0f172a; border-bottom: 1px solid #e2e8f0;">${escapePassHtml_(details.teamName)}</td>
                      </tr>
                      <tr>
                        <td style="padding: 10px 16px; font-size: 13px; color: #64748b; border-bottom: 1px solid #e2e8f0;">College / Inst.</td>
                        <td style="padding: 10px 16px; font-size: 13px; font-weight: 600; color: #0f172a; border-bottom: 1px solid #e2e8f0;">${escapePassHtml_(details.college)}</td>
                      </tr>
                      <tr>
                        <td style="padding: 10px 16px; font-size: 13px; color: #64748b; border-bottom: 1px solid #e2e8f0;">Workshop Date</td>
                        <td style="padding: 10px 16px; font-size: 13px; font-weight: 700; color: #0284c7; border-bottom: 1px solid #e2e8f0;">November 20, 2026 · 08:30 AM IST</td>
                      </tr>
                      <tr>
                        <td style="padding: 10px 16px; font-size: 13px; color: #64748b;">Venue</td>
                        <td style="padding: 10px 16px; font-size: 13px; font-weight: 600; color: #0f172a;">RB Seminar Hall, SIMATS Engineering, Chennai</td>
                      </tr>
                    </table>
                  </td>
                </tr>

                ${membersListHtml ? `
                <tr>
                  <td style="padding: 8px 28px 16px 28px;">
                    <div style="font-size: 13px; font-weight: 700; color: #334155; text-transform: uppercase; margin-bottom: 8px;">
                      👥 Registered Co-Delegates
                    </div>
                    <ul style="margin: 0; padding-left: 20px; font-size: 13px; line-height: 1.6;">
                      ${membersListHtml}
                    </ul>
                  </td>
                </tr>
                ` : ''}

                <!-- ID CARD MANDATORY NOTICE -->
                <tr>
                  <td style="padding: 0 28px 16px 28px;">
                    <div style="background-color: #f0fdf4; border: 1px solid #86efac; border-radius: 8px; padding: 14px; text-align: left;">
                      <strong style="color: #166534; font-size: 13px; display: block; margin-bottom: 4px;">
                        🪪 Mandatory Check-In Requirement
                      </strong>
                      <span style="color: #14532d; font-size: 12.5px; line-height: 1.5;">
                        <strong>All students must bring their official college ID cards</strong> and downloaded digital pass for reception check-in & IET certificate verification.
                      </span>
                    </div>
                  </td>
                </tr>

                <!-- FOOTER -->
                <tr>
                  <td style="background-color: #0f172a; padding: 24px; text-align: center; color: #94a3b8; font-size: 12px; line-height: 1.5;">
                    <div style="color: #ffffff; font-weight: 700; margin-bottom: 4px;">
                      Department of Medical Biotechnology · SIMATS Engineering
                    </div>
                    <div>Saveetha Nagar, Thandalam, Chennai, Tamil Nadu - 602105</div>
                  </td>
                </tr>

              </table>
            </td>
          </tr>
        </table>
      </body>
      </html>
    `;
    
    var plainBody = "Dear " + details.leaderName + ",\n\n" +
                    "Your team " + details.teamName + " [Pass ID: " + details.teamId + "] is confirmed for CRISPR '26!\n\n" +
                    "Workshop Date: November 20, 2026\n" +
                    "Reporting Time: 08:30 AM IST\n" +
                    "Venue: RB Seminar Hall, SIMATS Engineering, Chennai.\n\n" +
                    "⚠️ MANDATORY: All students must bring their official physical college ID cards and laptops.\n\n" +
                    "Live Pass Link: " + passUrl + "\n\n" +
                    "Department of Medical Biotechnology,\nSIMATS Engineering.";
    
    var senderEmail = Session.getActiveUser().getEmail() || getSecret('PRIMARY_ADMIN_EMAIL', '');
    var emailOptions = {
      name: "CRISPR '26 Organizing Committee",
      replyTo: senderEmail,
      htmlBody: htmlBody
    };
    if (qrBlob) {
      emailOptions.inlineImages = { synoraQrPass: qrBlob };
      emailOptions.attachments = [qrBlob];
    }

    try {
      MailApp.sendEmail({
        to: details.leaderEmail,
        name: "CRISPR '26 Organizing Committee",
        replyTo: senderEmail,
        subject: subject,
        body: plainBody,
        htmlBody: htmlBody,
        inlineImages: qrBlob ? { synoraQrPass: qrBlob } : undefined,
        attachments: qrBlob ? [qrBlob] : undefined
      });
      console.log("✅ Confirmation email pass dispatched directly to Team Leader (" + details.leaderEmail + ")");
      return true;
    } catch (mErr) {
      try {
        GmailApp.sendEmail(details.leaderEmail, subject, plainBody, emailOptions);
        console.log("✅ Confirmation pass dispatched via GmailApp fallback to Team Leader (" + details.leaderEmail + ")");
        return true;
      } catch (gErr) {
        console.log("❌ Email send failure to Team Leader (" + details.leaderEmail + "): " + gErr.toString());
        return false;
      }
    }
  } catch (err) {
    console.log("❌ Failure in sendRegistrationConfirmationEmail: " + err.toString());
    return false;
  }
}

// ─── DYNAMIC 4-STAGE EVENT STATE MACHINE HTML RENDERER ───────────────
function escapePassHtml_(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderStateMachinePassHtml(data) {
  var isNotFound = !data || data.notFound === true;
  if (!data) {
    data = {
      teamId: "INVALID",
      teamName: "Pass Not Found",
      college: "—",
      leaderName: "—",
      track: "CRISPR Gene Editing Technologies",
      status: "Not Found",
      notFound: true
    };
  }

  var safeTeamId = escapePassHtml_(data.teamId || "INVALID");
  var safeTeamName = escapePassHtml_(data.teamName || "Registered Team");
  var safeCollege = escapePassHtml_(data.college || "—");
  var safeTrack = escapePassHtml_(data.track || "CRISPR Gene Editing Technologies");
  var safeLeaderName = escapePassHtml_(data.leaderName || "—");
  var safeLeaderEmail = escapePassHtml_(data.leaderEmail || "");
  var safeLeaderPhone = escapePassHtml_(data.leaderPhone || "");
  var safeLeaderDesig = escapePassHtml_(data.leaderDesignation || "");
  var safeRegisteredAt = escapePassHtml_(data.registeredAt || "");
  var safeCheckinTime = escapePassHtml_(data.checkinTime || data.checkInTime || "");
  var safeVerifiedBy = escapePassHtml_(data.verifiedBy || "");
  var rawCollegeType = String(data.collegeType || "external").toLowerCase();
  var isInternal = rawCollegeType.indexOf("internal") !== -1;
  var rawCat = String(data.participantCategory || "student").toLowerCase();
  var categoryLabel = rawCat.indexOf("faculty") !== -1 ? "Faculty / Researcher" : "Student Delegate";
  var feeLabel = isInternal ? "₹0 (SIMATS Internal · Free)" : ("₹" + Number(data.totalFee || 0));

  var statusRaw = isNotFound
    ? "Not Found"
    : (data.checkedIn ? "Checked-In" : String(data.status || "Registered"));
  var statusNorm = statusRaw.toLowerCase().trim();
  var safeStatus = escapePassHtml_(statusRaw);

  var isCheckedIn = !isNotFound && (Boolean(data.checkedIn) || statusNorm === "checked-in" || statusNorm === "present" || statusNorm === "active");
  var isSubmitted = !isNotFound && (statusNorm === "submitted" || statusNorm === "evaluating" || statusNorm === "locked");
  var isCertified = !isNotFound && (statusNorm === "certified" || statusNorm === "completed" || statusNorm === "winner");

  var badgeText = "✓ REGISTRATION VERIFIED";
  var badgeColor = "#22c55e";
  var badgeBg = "#052e16";

  if (isNotFound) {
    badgeText = "✕ PASS NOT FOUND";
    badgeColor = "#f43f5e";
    badgeBg = "#4c0519";
  } else if (isCheckedIn) {
    badgeText = "✓ ATTENDANCE MARKED · PRESENT";
    badgeColor = "#22d3ee";
    badgeBg = "#083344";
  } else if (isSubmitted) {
    badgeText = "🔒 EVALUATION LOCKED";
    badgeColor = "#f59e0b";
    badgeBg = "#451a03";
  } else if (isCertified) {
    badgeText = "🎓 IET CERTIFICATE RELEASED";
    badgeColor = "#a855f7";
    badgeBg = "#3b0764";
  }

  var coDelegateCount = 0;
  var membersHtml = "";
  if (!isNotFound && Array.isArray(data.memberDetails) && data.memberDetails.length > 0) {
    for (var d = 0; d < data.memberDetails.length; d++) {
      var md = data.memberDetails[d];
      if (!md || !md.name) continue;
      coDelegateCount++;
      var mNum = coDelegateCount + 1; // Member 1 is Team Leader
      var metaParts = [];
      if (md.designation) metaParts.push(escapePassHtml_(md.designation));
      if (md.email) metaParts.push(escapePassHtml_(md.email));
      if (md.phone) metaParts.push(escapePassHtml_(md.phone));
      membersHtml +=
        '<div class="member-card">' +
          '<div class="member-top">' +
            '<span class="member-role">Member ' + mNum + '</span>' +
            '<span class="member-name">' + escapePassHtml_(md.name) + '</span>' +
          '</div>' +
          (metaParts.length > 0
            ? '<div class="member-meta">' + metaParts.join(' · ') + '</div>'
            : '') +
        '</div>';
    }
  } else if (!isNotFound && data.members) {
    var rawList = Array.isArray(data.members)
      ? data.members
      : data.members.toString().split(/[,;\n]/);
    for (var m = 0; m < rawList.length; m++) {
      var mItem = String(rawList[m] || "").trim();
      if (!mItem) continue;
      if (/^\d{1,2}\/\d{1,2}\/\d{2,4}/.test(mItem)) continue;
      if (/^\d{1,2}:\d{1,2}/.test(mItem)) continue;
      if (/^(am|pm|registered|checked-in|submitted|certified|pending|sent|none)$/i.test(mItem)) continue;
      coDelegateCount++;
      membersHtml +=
        '<div class="member-card">' +
          '<div class="member-top">' +
            '<span class="member-role">Member ' + (coDelegateCount + 1) + '</span>' +
            '<span class="member-name">' + escapePassHtml_(mItem) + '</span>' +
          '</div>' +
        '</div>';
    }
  }
  var totalDelegates = isNotFound ? 0 : (1 + coDelegateCount);
  var leaderMetaParts = [];
  if (safeLeaderDesig) leaderMetaParts.push(safeLeaderDesig);
  if (safeLeaderEmail) leaderMetaParts.push(safeLeaderEmail);
  if (safeLeaderPhone) leaderMetaParts.push(safeLeaderPhone);
  var sitePassUrl = "https://kandukurijagan1.github.io/synora-26/?id=" + encodeURIComponent(String(data.teamId || "")) + "#pass";

  return `
    <!DOCTYPE html>
    <html lang="en">
    <head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <title>CRISPR '26 · Entry Pass - ${safeTeamName} [${safeTeamId}]</title>
      <style>
        * { box-sizing: border-box; margin: 0; padding: 0; }
        body {
          font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
          background: radial-gradient(circle at top, #170b33 0%, #03000a 55%);
          color: #f8fafc;
          min-height: 100vh;
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          padding: 18px 14px;
        }
        .pass-card {
          width: 100%;
          max-width: 520px;
          background: #0d071e;
          border: 1px solid rgba(56, 189, 248, 0.35);
          border-radius: 22px;
          overflow: hidden;
          box-shadow: 0 24px 60px rgba(0, 0, 0, 0.75), 0 0 36px rgba(124, 58, 237, 0.22);
        }
        .pass-header {
          background: linear-gradient(135deg, #1e1035 0%, #090514 100%);
          padding: 26px 22px 28px;
          text-align: center;
          border-bottom: 2px solid ${badgeColor};
        }
        .event-sub {
          font-size: 11px;
          font-weight: 700;
          color: #22d3ee;
          letter-spacing: 1.8px;
          text-transform: uppercase;
          margin-bottom: 5px;
        }
        .event-title {
          font-size: 30px;
          font-weight: 900;
          color: #ffffff;
          letter-spacing: -0.5px;
          margin-bottom: 4px;
        }
        .dept-title { font-size: 12px; color: #94a3b8; }
        .badge-wrap { text-align: center; margin: -15px 0 12px 0; }
        .verified-pill {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          background: ${badgeBg};
          border: 1px solid ${badgeColor};
          color: ${badgeColor};
          font-size: 11.5px;
          font-weight: 800;
          padding: 7px 18px;
          border-radius: 9999px;
          text-transform: uppercase;
          letter-spacing: 0.7px;
          box-shadow: 0 6px 18px rgba(0, 0, 0, 0.45);
        }
        .pass-body { padding: 14px 20px 20px; }
        .kpi-grid {
          display: grid;
          grid-template-columns: repeat(3, 1fr);
          gap: 8px;
          margin-bottom: 14px;
        }
        .kpi {
          background: rgba(255, 255, 255, 0.035);
          border: 1px solid rgba(255, 255, 255, 0.08);
          border-radius: 12px;
          padding: 10px 8px;
          text-align: center;
        }
        .kpi-label {
          font-size: 9.5px;
          color: #94a3b8;
          text-transform: uppercase;
          letter-spacing: 0.7px;
          margin-bottom: 3px;
        }
        .kpi-value { font-size: 12.5px; font-weight: 800; color: #f8fafc; }
        .section-title {
          font-size: 10.5px;
          font-weight: 800;
          color: #22d3ee;
          text-transform: uppercase;
          letter-spacing: 1.2px;
          margin: 14px 0 7px 0;
        }
        .info-box {
          background: rgba(255, 255, 255, 0.03);
          border: 1px solid rgba(255, 255, 255, 0.08);
          border-radius: 14px;
          padding: 12px 14px;
          margin-bottom: 12px;
        }
        .info-row {
          display: flex;
          justify-content: space-between;
          align-items: baseline;
          gap: 10px;
          padding: 5.5px 0;
          border-bottom: 1px dashed rgba(255, 255, 255, 0.06);
          font-size: 13px;
        }
        .info-row:last-child { border-bottom: none; }
        .info-label { color: #94a3b8; font-size: 12px; flex-shrink: 0; }
        .info-val {
          color: #f8fafc;
          font-weight: 600;
          text-align: right;
          word-break: break-word;
        }
        .member-card {
          padding: 9px 11px;
          border-radius: 10px;
          background: rgba(15, 23, 42, 0.65);
          border: 1px solid rgba(255, 255, 255, 0.08);
          margin-bottom: 7px;
        }
        .member-card:last-child { margin-bottom: 0; }
        .member-card.leader {
          border-color: rgba(249, 115, 22, 0.4);
          background: rgba(249, 115, 22, 0.07);
        }
        .member-top {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          flex-wrap: wrap;
        }
        .member-role {
          font-size: 10px;
          font-weight: 800;
          text-transform: uppercase;
          letter-spacing: 0.6px;
          color: #38bdf8;
          background: rgba(56, 189, 248, 0.12);
          border: 1px solid rgba(56, 189, 248, 0.3);
          padding: 2px 8px;
          border-radius: 999px;
        }
        .member-card.leader .member-role {
          color: #fdba74;
          background: rgba(249, 115, 22, 0.16);
          border-color: rgba(249, 115, 22, 0.4);
        }
        .member-name { font-size: 13.5px; font-weight: 700; color: #ffffff; }
        .member-meta {
          margin-top: 4px;
          font-size: 11px;
          color: #94a3b8;
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
          word-break: break-word;
        }
        .state-highlight-box {
          border-radius: 14px;
          padding: 13px 14px;
          margin-bottom: 14px;
          font-size: 12.5px;
          line-height: 1.55;
        }
        .privacy-note {
          font-size: 11px;
          color: #94a3b8;
          margin-top: 8px;
          line-height: 1.45;
        }
        .actions {
          display: flex;
          flex-wrap: wrap;
          gap: 8px;
          margin-top: 14px;
        }
        .btn {
          flex: 1 1 140px;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 6px;
          padding: 10px 14px;
          border-radius: 10px;
          text-decoration: none;
          font-size: 12px;
          font-weight: 700;
          border: 1px solid rgba(255, 255, 255, 0.12);
          background: rgba(255, 255, 255, 0.05);
          color: #f8fafc;
          cursor: pointer;
        }
        .btn-primary {
          background: linear-gradient(135deg, #ea580c 0%, #dc2626 100%);
          border-color: rgba(251, 146, 60, 0.5);
          color: #ffffff;
        }
        .btn-wa {
          background: rgba(34, 197, 94, 0.16);
          border-color: rgba(34, 197, 94, 0.45);
          color: #86efac;
        }
        .pass-footer {
          text-align: center;
          padding: 14px 20px;
          background: rgba(0, 0, 0, 0.45);
          border-top: 1px solid rgba(255, 255, 255, 0.06);
          font-size: 11px;
          color: #94a3b8;
          line-height: 1.55;
        }
      </style>
    </head>
    <body>
      <div class="pass-card">
        <div class="pass-header">
          <div class="event-sub">SIMATS ENGINEERING · BIOTECHNOLOGY</div>
          <div class="event-title">CRISPR '26</div>
          <div class="dept-title">National Workshop · Sponsored by IET</div>
        </div>

        <div class="badge-wrap">
          <span class="verified-pill">${badgeText}</span>
        </div>

        <div class="pass-body">
          ${isNotFound ? `
            <div class="state-highlight-box" style="background:rgba(244,63,94,0.12); border:1px solid rgba(244,63,94,0.45); color:#ffe4e6;">
              <div style="font-weight:800; color:#fda4af; margin-bottom:4px; font-size:13.5px;">No Registration Found</div>
              <div>We could not match Pass ID <strong>${safeTeamId}</strong> in the official roster. Double-check the Pass ID on your confirmation email or contact the organizers.</div>
            </div>
          ` : `
            ${isCheckedIn ? `
              <div class="state-highlight-box" style="background:rgba(34,211,238,0.1); border:1px solid rgba(34,211,238,0.4); color:#e0f2fe;">
                <div style="font-weight:800; color:#67e8f9; margin-bottom:3px; font-size:13.5px;">✓ Your team attendance is marked!</div>
                <div>Check-in recorded: <strong>${safeCheckinTime || 'Present at venue'}</strong>${safeVerifiedBy ? ' · Verified by <strong>' + safeVerifiedBy + '</strong>' : ''}</div>
                <div style="margin-top:5px; font-size:11.5px; color:#cbd5e1;">Venue: <strong>RB Seminar Hall</strong> · Wi-Fi: <strong>SIMATS_EVENT</strong></div>
              </div>
            ` : `
              <div class="state-highlight-box" style="background:rgba(34,197,94,0.08); border:1px solid rgba(34,197,94,0.3); color:#dcfce7;">
                <div style="font-weight:700; color:#86efac; font-size:13px;">Valid Entry Pass · Ready for Venue Check-In</div>
                <div style="font-size:11.5px; color:#cbd5e1; margin-top:2px;">Present this QR pass with original physical College ID cards for all ${totalDelegates} delegate(s) at RB Seminar Hall.</div>
              </div>
            `}

            <div class="kpi-grid">
              <div class="kpi">
                <div class="kpi-label">Delegates</div>
                <div class="kpi-value" style="color:#38bdf8;">${totalDelegates} Member${totalDelegates === 1 ? '' : 's'}</div>
              </div>
              <div class="kpi">
                <div class="kpi-label">Type</div>
                <div class="kpi-value" style="color:${isInternal ? '#86efac' : '#fdba74'};">${isInternal ? 'SIMATS' : 'External'}</div>
              </div>
              <div class="kpi">
                <div class="kpi-label">Fee</div>
                <div class="kpi-value" style="color:#fbbf24;">${isInternal ? '₹0 Free' : ('₹' + Number(data.totalFee || 0))}</div>
              </div>
            </div>

            <div class="section-title">Team Identification</div>
            <div class="info-box">
              <div class="info-row">
                <span class="info-label">Pass ID</span>
                <span class="info-val" style="color:#38bdf8; font-size:14.5px; font-weight:800; font-family:ui-monospace,monospace;">${safeTeamId}</span>
              </div>
              <div class="info-row">
                <span class="info-label">Team Name</span>
                <span class="info-val" style="color:#ffffff; font-weight:700;">${safeTeamName}</span>
              </div>
              <div class="info-row">
                <span class="info-label">Institution</span>
                <span class="info-val">${safeCollege}</span>
              </div>
              <div class="info-row">
                <span class="info-label">Category</span>
                <span class="info-val">${categoryLabel} · ${isInternal ? 'SIMATS Internal' : 'External College'}</span>
              </div>
              <div class="info-row">
                <span class="info-label">Track</span>
                <span class="info-val">${safeTrack}</span>
              </div>
              <div class="info-row">
                <span class="info-label">Fee Summary</span>
                <span class="info-val" style="color:#fbbf24;">${feeLabel}</span>
              </div>
              <div class="info-row">
                <span class="info-label">Attendance</span>
                <span class="info-val" style="color:${isCheckedIn ? '#22d3ee' : '#fcd34d'};">${isCheckedIn ? ('Marked ✓' + (safeCheckinTime ? ' (' + safeCheckinTime + ')' : '')) : 'Pending Check-In'}</span>
              </div>
              ${safeRegisteredAt ? `
              <div class="info-row">
                <span class="info-label">Registered On</span>
                <span class="info-val" style="font-size:12px;">${safeRegisteredAt}</span>
              </div>` : ''}
            </div>

            <div class="section-title">Complete Team Roster (${totalDelegates} Delegate${totalDelegates === 1 ? '' : 's'})</div>
            <div class="info-box">
              <div class="member-card leader">
                <div class="member-top">
                  <span class="member-role">Member 1 · Team Leader</span>
                  <span class="member-name">${safeLeaderName}</span>
                </div>
                ${leaderMetaParts.length > 0 ? '<div class="member-meta">' + leaderMetaParts.join(' · ') + '</div>' : ''}
              </div>
              ${membersHtml || '<div style="font-size:12px; color:#94a3b8; font-style:italic; padding:6px 2px;">No co-delegates listed.</div>'}
              <div class="privacy-note">
                🔒 Contact details are masked publicly for participant privacy. Full unmasked member contacts and payment receipts are visible only to authorized organizers inside the Organizer Desk Scanner.
              </div>
            </div>
          `}

          <div class="section-title">Event Schedule & Logistics</div>
          <div class="info-box" style="background:rgba(6,182,212,0.04); border-color:rgba(6,182,212,0.22);">
            <div style="font-size:12.5px; line-height:1.65; color:#cbd5e1;">
              <div><strong>📍 Venue:</strong> RB Seminar Hall, SIMATS Engineering, Chennai</div>
              <div><strong>⏰ Date:</strong> November 20, 2026 · 08:30 AM IST</div>
              <div><strong>🪪 Requirement:</strong> All delegates must carry original physical college ID cards.</div>
            </div>
          </div>

          <div class="actions">
            ${!isNotFound ? `
              <button type="button" class="btn" onclick="copyPassId(this)" data-id="${safeTeamId}">📋 Copy Pass ID</button>
              <a class="btn btn-primary" href="${sitePassUrl}" target="_blank" rel="noopener">🪪 Full Digital Pass</a>
              <a class="btn btn-wa" href="${WHATSAPP_GROUP_LINK}" target="_blank" rel="noopener">💬 WhatsApp Group</a>
            ` : `
              <a class="btn btn-primary" href="https://kandukurijagan1.github.io/synora-26/#pass" target="_blank" rel="noopener">Open Digital Pass Lookup</a>
            `}
          </div>
        </div>

        <div class="pass-footer">
          CRISPR '26 Official Portal · SIMATS Engineering<br>
          Verification Status: <strong style="color:#e2e8f0;">${safeStatus}</strong> · Pass ID: <strong style="color:#38bdf8;">${safeTeamId}</strong>
        </div>
      </div>
      <script>
        function copyPassId(btn) {
          var id = btn.getAttribute('data-id') || '';
          if (navigator.clipboard && id) {
            navigator.clipboard.writeText(id).then(function() {
              btn.textContent = '✓ Copied!';
              setTimeout(function() { btn.textContent = '📋 Copy Pass ID'; }, 1800);
            });
          }
        }
      </script>
    </body>
    </html>
  `;
}

// ─── PASS LOOKUP FROM REGISTRATION SHEET ─────────────────────────────
function findTicketByIdOrEmail(ss, query, verifyEmail) {
  ss = getSpreadsheet(ss);
  if (!ss) return null;

  var meta = findRegistrationSheetAndColumnMap(ss);
  if (!meta || !meta.sheet) return null;

  var sheet = meta.sheet;
  var colMap = meta.colMap;
  var data = sheet.getDataRange().getValues();
  if (data.length <= 1) return null;

  var cleanQuery = String(query || "").trim();
  var urlMatch = cleanQuery.match(/(?:pass[=/]|id=)?(SYN(?:26)?-[A-Z0-9]{3,5}-[A-Z0-9]{3,5}|SYN-\d{4})/i);
  if (urlMatch && urlMatch[1]) {
    cleanQuery = urlMatch[1];
  }
  
  var upperQ = cleanQuery.toUpperCase();
  var lowerQ = cleanQuery.toLowerCase();
  var phoneQ = cleanQuery.replace(/\D/g, "");
  var emailQ = String(verifyEmail || query || "").toLowerCase().trim();

  var presentMap = getPresentTeamIdsMap(ss);

  for (var i = 1; i < data.length; i++) {
    var row = data[i];
    
    var rowTeamId = String(row[colMap.teamId] || "").trim().toUpperCase();
    var rowTeamName = String(row[colMap.teamName] || "").trim();
    var rowLeaderEmail = String(row[colMap.leaderEmail] || "").trim().toLowerCase();
    var rowLeaderMobile = String(row[colMap.leaderMobile] || "").replace(/\D/g, "");
    
    var isMatch = false;

    if (upperQ && rowTeamId === upperQ) isMatch = true;
    else if (emailQ && rowLeaderEmail === emailQ) isMatch = true;
    else if (phoneQ && phoneQ.length >= 7 && rowLeaderMobile.includes(phoneQ)) isMatch = true;
    else if (upperQ && rowTeamName.toUpperCase() === upperQ) isMatch = true;

    if (!isMatch && upperQ) {
      for (var c = 0; c < row.length; c++) {
        var cellVal = String(row[c] || "").trim();
        if (cellVal.toUpperCase() === upperQ || cellVal.toLowerCase() === lowerQ) {
          isMatch = true;
          break;
        }
      }
    }

    if (isMatch) {
      var leaderName = String(row[colMap.leaderName] || "").trim();
      var college = String(row[colMap.college] || "SIMATS Engineering").trim();
      var track = colMap.track !== undefined && row[colMap.track] ? String(row[colMap.track]) : "CRISPR Gene Editing Technologies";
      var category = colMap.category !== undefined && row[colMap.category] ? String(row[colMap.category]) : "student";
      var collegeType = colMap.collegeType !== undefined && row[colMap.collegeType] ? String(row[colMap.collegeType]) : "external";
      var leaderDesignation = colMap.leaderDesignation !== undefined ? String(row[colMap.leaderDesignation] || "") : "";
      
      var member1 = colMap.member1Name !== undefined ? String(row[colMap.member1Name] || "").trim() : (row[7] ? String(row[7]).trim() : "");
      var member2 = colMap.member2Name !== undefined ? String(row[colMap.member2Name] || "").trim() : (row[10] ? String(row[10]).trim() : "");
      var member3 = colMap.member3Name !== undefined ? String(row[colMap.member3Name] || "").trim() : (row[13] ? String(row[13]).trim() : "");
      
      var members = [member1, member2, member3].filter(Boolean);
      if (members.length === 0 && colMap.members !== undefined && row[colMap.members]) {
        var rawM = String(row[colMap.members] || "").trim();
        members = rawM.split(/[,;\n]/).map(function(s) { return s.trim(); }).filter(Boolean);
      }
      var isPresent = presentMap[rowTeamId] !== undefined || (colMap.attendanceStatus !== undefined && String(row[colMap.attendanceStatus] || "").toUpperCase() === "PRESENT");

      return {
        teamId: rowTeamId || cleanQuery,
        teamName: rowTeamName || "Registered Team",
        track: track,
        participantCategory: category,
        college: college,
        collegeType: collegeType,
        leaderName: leaderName,
        leaderEmail: String(row[colMap.leaderEmail] || ""),
        leaderPhone: String(row[colMap.leaderMobile] || ""),
        leaderDesignation: leaderDesignation,
        members: members,
        memberDetails: [
          member1 ? { 
            name: member1, 
            email: colMap.member1Email !== undefined ? String(row[colMap.member1Email] || "") : "", 
            phone: colMap.member1Mobile !== undefined ? String(row[colMap.member1Mobile] || "") : "", 
            designation: colMap.member1Designation !== undefined ? String(row[colMap.member1Designation] || "") : "", 
            role: "Member 2" 
          } : null,
          member2 ? { 
            name: member2, 
            email: colMap.member2Email !== undefined ? String(row[colMap.member2Email] || "") : "", 
            phone: colMap.member2Mobile !== undefined ? String(row[colMap.member2Mobile] || "") : "", 
            designation: "", 
            role: "Member 3" 
          } : null,
          member3 ? { 
            name: member3, 
            email: colMap.member3Email !== undefined ? String(row[colMap.member3Email] || "") : "", 
            phone: colMap.member3Mobile !== undefined ? String(row[colMap.member3Mobile] || "") : "", 
            designation: "", 
            role: "Member 4" 
          } : null
        ].filter(Boolean),
        totalFee: String(collegeType || "").toLowerCase().indexOf("internal") !== -1 ? 0 : (colMap.totalFee !== undefined && row[colMap.totalFee] !== "" && row[colMap.totalFee] !== null && row[colMap.totalFee] !== undefined ? Number(row[colMap.totalFee]) : 400),
        txnId: colMap.txnId !== undefined ? String(row[colMap.txnId] || "") : "",
        paymentReceiptUrl: colMap.receiptUrl !== undefined ? String(row[colMap.receiptUrl] || "") : "",
        checkedIn: isPresent,
        checkinTime: presentMap[rowTeamId]?.checkinTime || (colMap.checkinTime !== undefined ? String(row[colMap.checkinTime] || "") : ""),
        verifiedBy: presentMap[rowTeamId]?.verifiedBy || (colMap.verifiedBy !== undefined ? String(row[colMap.verifiedBy] || "") : ""),
        registeredAt: colMap.timestamp !== undefined ? String(row[colMap.timestamp] || "") : "",
        status: isPresent ? "Checked-In" : "Registered"
      };
    }
  }

  return null;
}

// ─── FETCH ALL REGISTERED TEAMS (LIVE SYNC) ──────────────────────────
function getAllTeamsCached_(ss) {
  var CACHE_KEY = "synora_all_teams_v1";
  try {
    var cache = CacheService.getScriptCache();
    var cached = cache.get(CACHE_KEY);
    if (cached) return JSON.parse(cached);
    var teams = getAllTeamsFromRegistrationSheet(ss);
    var serialized = JSON.stringify(teams);
    if (serialized.length < 90000) {
      cache.put(CACHE_KEY, serialized, 45);
    }
    return teams;
  } catch (err) {
    return getAllTeamsFromRegistrationSheet(ss);
  }
}

function getAllTeamsFromRegistrationSheet(ss) {
  ss = getSpreadsheet(ss);
  if (!ss) return [];

  var meta = findRegistrationSheetAndColumnMap(ss);
  if (!meta || !meta.sheet) return [];

  var sheet = meta.sheet;
  var colMap = meta.colMap;
  var data = sheet.getDataRange().getValues();
  if (data.length <= 1) return [];

  var presentMap = getPresentTeamIdsMap(ss);
  var results = [];

  for (var i = 1; i < data.length; i++) {
    var row = data[i];
    var rowTeamId = String(row[colMap.teamId] || "").trim();
    var rowTeamName = String(row[colMap.teamName] || "").trim();
    var rowLeaderEmail = String(row[colMap.leaderEmail] || "").trim();

    if (!rowTeamId && !rowTeamName && !rowLeaderEmail) continue;
    if (rowTeamId.toLowerCase() === "team id" || rowTeamId.toLowerCase() === "teamid") continue;

    var leaderName = String(row[colMap.leaderName] || "").trim();
    var college = String(row[colMap.college] || "SIMATS Engineering").trim();
    var track = colMap.track !== undefined && row[colMap.track] ? String(row[colMap.track]) : "CRISPR Gene Editing Technologies";
    var category = colMap.category !== undefined && row[colMap.category] ? String(row[colMap.category]) : "student";
    var collegeType = colMap.collegeType !== undefined && row[colMap.collegeType] ? String(row[colMap.collegeType]) : "external";
    var leaderDesignation = colMap.leaderDesignation !== undefined ? String(row[colMap.leaderDesignation] || "") : "";
    
    var member1 = colMap.member1Name !== undefined ? String(row[colMap.member1Name] || "").trim() : "";
    var member2 = colMap.member2Name !== undefined ? String(row[colMap.member2Name] || "").trim() : "";
    var member3 = colMap.member3Name !== undefined ? String(row[colMap.member3Name] || "").trim() : "";
    
    var members = [member1, member2, member3].filter(Boolean);
    var upperId = rowTeamId.toUpperCase();
    var isPresent = presentMap[upperId] !== undefined || (colMap.attendanceStatus !== undefined && String(row[colMap.attendanceStatus] || "").toUpperCase() === "PRESENT");

    results.push({
      teamId: rowTeamId,
      teamName: rowTeamName || "Registered Team",
      track: track,
      participantCategory: category,
      college: college,
      collegeType: collegeType,
      leaderName: leaderName,
      leaderEmail: rowLeaderEmail,
      leaderPhone: String(row[colMap.leaderMobile] || ""),
      leaderDesignation: leaderDesignation,
      members: members,
      memberDetails: [
        member1 ? { 
          name: member1, 
          email: colMap.member1Email !== undefined ? String(row[colMap.member1Email] || "") : "", 
          phone: colMap.member1Mobile !== undefined ? String(row[colMap.member1Mobile] || "") : "", 
          designation: colMap.member1Designation !== undefined ? String(row[colMap.member1Designation] || "") : "", 
          role: "Member 2" 
        } : null,
        member2 ? { 
          name: member2, 
          email: colMap.member2Email !== undefined ? String(row[colMap.member2Email] || "") : "", 
          phone: colMap.member2Mobile !== undefined ? String(row[colMap.member2Mobile] || "") : "", 
          designation: "", 
          role: "Member 3" 
        } : null,
        member3 ? { 
          name: member3, 
          email: colMap.member3Email !== undefined ? String(row[colMap.member3Email] || "") : "", 
          phone: colMap.member3Mobile !== undefined ? String(row[colMap.member3Mobile] || "") : "", 
          designation: "", 
          role: "Member 4" 
        } : null
      ].filter(Boolean),
      totalFee: String(collegeType || "").toLowerCase().indexOf("internal") !== -1 ? 0 : (colMap.totalFee !== undefined && row[colMap.totalFee] !== "" && row[colMap.totalFee] !== null && row[colMap.totalFee] !== undefined ? Number(row[colMap.totalFee]) : 400),
      txnId: colMap.txnId !== undefined ? String(row[colMap.txnId] || "") : "",
      paymentReceiptUrl: colMap.receiptUrl !== undefined ? String(row[colMap.receiptUrl] || "") : "",
      checkedIn: isPresent,
      checkinTime: presentMap[upperId]?.checkinTime || (colMap.checkinTime !== undefined ? String(row[colMap.checkinTime] || "") : ""),
      verifiedBy: presentMap[upperId]?.verifiedBy || (colMap.verifiedBy !== undefined ? String(row[colMap.verifiedBy] || "") : ""),
      registeredAt: colMap.timestamp !== undefined ? String(row[colMap.timestamp] || "") : ""
    });
  }

  return results;
}

// ─── HELPER: MAP OF PRESENT TEAMS FROM ATTENDANCE SHEET ──────────────
function getPresentTeamIdsMap(ss) {
  var map = {};
  try {
    var attSheet = ss.getSheetByName(CONFIG.ATTENDANCE_SHEET);
    if (!attSheet) return map;
    var data = attSheet.getDataRange().getValues();
    for (var i = 1; i < data.length; i++) {
      var tid = String(data[i][1] || "").trim().toUpperCase();
      if (tid) {
        map[tid] = {
          checkinTime: String(data[i][0] || ""),
          verifiedBy: String(data[i][14] || "Reception Desk")
        };
      }
    }
  } catch (e) {}
  return map;
}

// ─── CHECK-IN HANDLER (POPULATES ALL 16 COLUMNS) ─────────────────────
function handleCheckIn(ss, params, callback) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
  } catch (e) {
    return createJsonResponse({ status: "error", message: "Server busy, try again." }, callback);
  }

  try {
    params = params || {};
    ss = getSpreadsheet(ss);

    if (!ss) return createJsonResponse({ status: "error", message: "Google Sheet not accessible." }, callback);

    var query = String(params.teamId || params.id || params.email || params.phone || "").trim().toUpperCase();
    if (!query) return createJsonResponse({ status: "error", message: "Missing team ID." }, callback);

    var attSheet = getOrCreateSheet(ss, CONFIG.ATTENDANCE_SHEET);
    if (!attSheet) return createJsonResponse({ status: "error", message: "Could not access Attendance sheet." }, callback);

    var timestamp = formatISTDateTime(new Date());
    var verifier = params.organizerName || params.verifiedBy || "Reception Desk";

    // 1. Always update main Sheet1 (Status -> PRESENT, CheckInTime -> timestamp)
    var regSheet = getOrCreateSheet(ss, CONFIG.REGISTRATIONS_SHEET);
    if (regSheet) {
      var regData = regSheet.getDataRange().getValues();
      var hMap = getHeaderMap(regData[0]);
      var colTeamId = hMap.teamId !== -1 ? hMap.teamId : 0; // Col A
      var colStatus = hMap.status !== -1 ? hMap.status : 22; // Col W (23rd col)
      var colCheckIn = hMap.checkInTime !== -1 ? hMap.checkInTime : 23; // Col X (24th col)

      for (var r = 1; r < regData.length; r++) {
        var tid = String(regData[r][colTeamId] || "").trim().toUpperCase();
        var emailVal = (hMap.leaderEmail !== -1 ? String(regData[r][hMap.leaderEmail] || "") : "").trim().toUpperCase();
        if (tid === query || (emailVal && emailVal === query)) {
          regSheet.getRange(r + 1, colStatus + 1).setValue("PRESENT");
          regSheet.getRange(r + 1, colCheckIn + 1).setValue(timestamp);
          break;
        }
      }
    }

    // 2. Append to Attendance_CRISPR26 sheet if not already present
    var existingData = attSheet.getDataRange().getValues();
    var alreadyInAtt = false;
    for (var a = 1; a < existingData.length; a++) {
      if (String(existingData[a][1] || "").trim().toUpperCase() === query) {
        alreadyInAtt = true;
        break;
      }
    }

    if (!alreadyInAtt) {
      attSheet.appendRow([
        timestamp,
        sanitizeSheetCell(query),
        sanitizeSheetCell(params.teamName || ""),
        sanitizeSheetCell(params.leaderName || ""),
        sanitizeSheetCell(params.leaderEmail || ""),
        sanitizeSheetCell(params.leaderPhone || ""),
        sanitizeSheetCell(params.member1Name || ""),
        sanitizeSheetCell(params.member2Name || ""),
        sanitizeSheetCell(params.member3Name || ""),
        sanitizeSheetCell(params.presentHeadcount || ""),
        sanitizeSheetCell(params.college || ""),
        sanitizeSheetCell(params.category || ""),
        params.totalFee !== undefined && params.totalFee !== "" ? Number(params.totalFee) : "",
        sanitizeSheetCell(params.txnId || ""),
        sanitizeSheetCell(verifier),
        "PRESENT"
      ]);
    }
    
    return createJsonResponse({ status: "success", message: "Check-in recorded!", timestamp: timestamp }, callback);
  } finally {
    lock.releaseLock();
  }
}

// ─── BATCH CHECK-IN HANDLER (1 ScriptLock, 1 sheet scan for N teams) ──────
function handleBatchCheckIn(ss, params) {
  var lock = getScriptLockWithRetry(15000);
  if (!lock) {
    return createJsonResponse({ status: "busy", message: "Server busy processing batch check-in." });
  }
  try {
    params = params || {};
    ss = getSpreadsheet(ss);
    if (!ss) return createJsonResponse({ status: "error", message: "Google Sheet not accessible." });

    var items = [];
    if (Array.isArray(params.items)) {
      items = params.items;
    } else if (typeof params.items === "string" && params.items.trim()) {
      try { items = JSON.parse(params.items); } catch (pErr) { items = []; }
    }
    if (!items.length) return createJsonResponse({ status: "success", processed: 0, message: "Empty batch." });
    if (items.length > 50) items = items.slice(0, 50);

    var timestamp = formatISTDateTime(new Date());
    var byId = {};
    for (var k = 0; k < items.length; k++) {
      var it = items[k] || {};
      var tidKey = String(it.teamId || "").trim().toUpperCase();
      if (tidKey) byId[tidKey] = it;
    }

    var regSheet = getOrCreateSheet(ss, CONFIG.REGISTRATIONS_SHEET);
    if (regSheet && regSheet.getLastRow() > 1) {
      var regData = regSheet.getDataRange().getValues();
      var hMap = getHeaderMap(regData[0]);
      var colTeamId = hMap.teamId !== -1 ? hMap.teamId : 0;
      var colStatus = hMap.status !== -1 ? hMap.status : 22;
      var colCheckIn = hMap.checkInTime !== -1 ? hMap.checkInTime : 23;
      for (var r = 1; r < regData.length; r++) {
        var rId = String(regData[r][colTeamId] || "").trim().toUpperCase();
        var match = byId[rId];
        if (!match) continue;
        if (match.checkedIn === false) {
          regSheet.getRange(r + 1, colStatus + 1).setValue("Registered");
          regSheet.getRange(r + 1, colCheckIn + 1).setValue("");
        } else {
          regSheet.getRange(r + 1, colStatus + 1).setValue("PRESENT");
          regSheet.getRange(r + 1, colCheckIn + 1).setValue(timestamp);
        }
      }
    }

    var attSheet = getOrCreateSheet(ss, CONFIG.ATTENDANCE_SHEET);
    var existingMap = {};
    if (attSheet && attSheet.getLastRow() > 1) {
      var existingData = attSheet.getDataRange().getValues();
      for (var a = 1; a < existingData.length; a++) {
        var exId = String(existingData[a][1] || "").trim().toUpperCase();
        if (exId) existingMap[exId] = true;
      }
    }

    var rowsToAppend = [];
    var ids = Object.keys(byId);
    for (var j = 0; j < ids.length; j++) {
      var id = ids[j];
      var rec = byId[id];
      if (rec.checkedIn === false || existingMap[id]) continue;
      rowsToAppend.push([
        timestamp,
        sanitizeSheetCell(id),
        sanitizeSheetCell(rec.teamName || ""),
        sanitizeSheetCell(rec.leaderName || ""),
        sanitizeSheetCell(rec.leaderEmail || ""),
        sanitizeSheetCell(rec.leaderPhone || ""),
        "", "", "", "",
        sanitizeSheetCell(rec.college || ""),
        sanitizeSheetCell(rec.category || ""),
        rec.totalFee !== undefined && rec.totalFee !== "" ? Number(rec.totalFee) : "",
        sanitizeSheetCell(rec.txnId || ""),
        sanitizeSheetCell(rec.verifiedBy || "Organizer Desk"),
        "PRESENT"
      ]);
      existingMap[id] = true;
    }

    if (attSheet && rowsToAppend.length > 0) {
      attSheet.getRange(attSheet.getLastRow() + 1, 1, rowsToAppend.length, rowsToAppend[0].length).setValues(rowsToAppend);
    }

    return createJsonResponse({
      status: "success",
      processed: ids.length,
      appended: rowsToAppend.length,
      timestamp: timestamp
    });
  } finally {
    try { lock.releaseLock(); } catch (e) {}
  }
}

// ─── CHECK-OUT / UNCHECK HANDLER ─────────────────────────────────────────
function handleUncheck(ss, params) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
  } catch (e) {
    return createJsonResponse({ status: "error", message: "Server busy, try again." });
  }

  try {
    params = params || {};
    ss = getSpreadsheet(ss);

    var query = String(params.teamId || params.id || "").trim().toUpperCase();
    if (!query) return createJsonResponse({ status: "ready", message: "handleUncheck endpoint is ready." });

    var attSheet = getOrCreateSheet(ss, CONFIG.ATTENDANCE_SHEET);
    if (attSheet) {
      var attData = attSheet.getDataRange().getValues();
      for (var j = attData.length - 1; j >= 1; j--) {
        if (String(attData[j][1] || "").trim().toUpperCase() === query) {
          attSheet.deleteRow(j + 1);
          break;
        }
      }
    }
    
    // Clear in main Sheet1 for visual confirmation
    var regSheet = getOrCreateSheet(ss, CONFIG.REGISTRATIONS_SHEET);
    var regData = regSheet.getDataRange().getValues();
    var hMap = getHeaderMap(regData[0]);
    if (hMap.teamId !== -1 && hMap.status !== -1 && hMap.checkInTime !== -1) {
      for (var r = 1; r < regData.length; r++) {
        var tid = String(regData[r][hMap.teamId] || "").trim().toUpperCase();
        if (tid === query) {
          regSheet.getRange(r + 1, hMap.status + 1).setValue("Registered");
          regSheet.getRange(r + 1, hMap.checkInTime + 1).setValue("");
          break;
        }
      }
    }

    return createJsonResponse({ status: "success", message: "Attendance unregistered." });
  } finally {
    lock.releaseLock();
  }
}

// ─── DELETE TEAM REGISTRATION HANDLER (ADMIN ONLY) ───────────────────────
function handleDeleteTeam(ss, params) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
  } catch (e) {
    return createJsonResponse({ status: "error", message: "Server busy, try again." });
  }

  try {
    params = params || {};
    ss = getSpreadsheet(ss);
    if (!ss) return createJsonResponse({ status: "error", message: "Google Sheet not accessible." });

    var query = String(params.teamId || params.id || "").trim().toUpperCase();
    if (!query) return createJsonResponse({ status: "error", message: "Team ID is required." });

    var removedRegRows = 0;
    var removedAttRows = 0;

    var meta = findRegistrationSheetAndColumnMap(ss);
    var regSheet = (meta && meta.sheet) ? meta.sheet : ss.getSheetByName(CONFIG.REGISTRATIONS_SHEET);
    if (regSheet && regSheet.getLastRow() > 1) {
      var regData = regSheet.getDataRange().getValues();
      var hMap = getHeaderMap(regData[0]);
      var colId = hMap.teamId !== -1 ? hMap.teamId : 0;
      for (var r = regData.length - 1; r >= 1; r--) {
        var tid = String(regData[r][colId] || "").trim().toUpperCase();
        if (tid === query) {
          regSheet.deleteRow(r + 1);
          removedRegRows++;
        }
      }
    }

    var attSheet = ss.getSheetByName(CONFIG.ATTENDANCE_SHEET);
    if (attSheet && attSheet.getLastRow() > 1) {
      var attData = attSheet.getDataRange().getValues();
      for (var j = attData.length - 1; j >= 1; j--) {
        var attId = String(attData[j][1] || attData[j][0] || "").trim().toUpperCase();
        if (attId === query) {
          attSheet.deleteRow(j + 1);
          removedAttRows++;
        }
      }
    }

    try {
      CacheService.getScriptCache().removeAll(["cache_attendance_v2", "cache_stats_v2"]);
    } catch (cErr) {}

    return createJsonResponse({
      status: "success",
      removedRegRows: removedRegRows,
      removedAttRows: removedAttRows,
      message: removedRegRows > 0
        ? "Deleted team " + query + " from Google Sheets."
        : "Team " + query + " was not present in Google Sheets."
    });
  } finally {
    lock.releaseLock();
  }
}

// ─── GET ATTENDANCE LIST HANDLER ─────────────────────────────────────────
function getAttendanceList(ss) {
  ss = getSpreadsheet(ss);
  if (!ss) return [];

  var sheet = ss.getSheetByName(CONFIG.ATTENDANCE_SHEET);
  if (!sheet) return [];

  var data = sheet.getDataRange().getValues();
  if (data.length <= 1) return [];

  var results = [];
  for (var i = 1; i < data.length; i++) {
    var row = data[i];
    results.push({
      checkinTime: row[0],
      teamId: row[1],
      teamName: row[2],
      leaderName: row[3],
      leaderEmail: row[4],
      leaderPhone: row[5],
      member2: row[6],
      member3: row[7],
      member4: row[8],
      headcount: row[9],
      college: row[10],
      category: row[11],
      feePaid: row[12],
      txnId: row[13],
      verifiedBy: row[14],
      certificateEligibility: row[15]
    });
  }
  return results;
}

/**
 * ⚡ ADVANCED HIGH-CONCURRENCY SCRIPT LOCK HELPER
 * Protects 20+ concurrent judges/evaluators from collision & timeouts.
 * Employs exponential retry loop with randomized jitter to prevent lock starvation.
 */
function getScriptLockWithRetry(maxWaitMs) {
  var lock = LockService.getScriptLock();
  var timeout = maxWaitMs || 30000;
  var start = new Date().getTime();
  var attempt = 0;
  while (new Date().getTime() - start < timeout) {
    try {
      if (lock.tryLock(3500)) {
        return lock;
      }
    } catch (e) {}
    // Exponential backoff with randomized jitter prevents lock stampedes
    var baseDelay = Math.min(2000, 100 * Math.pow(2, Math.min(attempt, 5)));
    attempt++;
    Utilities.sleep(baseDelay + Math.floor(Math.random() * Math.max(80, baseDelay * 0.4)));
  }
  return null;
}

// ─── JURY EVALUATION HANDLERS ─────────────────────────────────────────
function handleSubmitEvaluation(ss, params, callback, authSession) {
  var lock = getScriptLockWithRetry(30000);
  if (!lock) {
    return createJsonResponse({ status: "busy", message: "Server busy processing simultaneous submissions. Queued for auto-retry." }, callback);
  }

  var updatedRowIndex = -1;
  var totalScoreVal = 0;
  var teamId = "";
  var teamName = "";
  var judgeId = "";
  var judgeName = "";
  var track = "";
  var inno = 0, tech = 0, exec = 0, defn = 0;
  var quickTags = "", feedback = "";
  var round = "Round 1";
  var leaderName = "", leaderEmail = "";

  try {
    params = params || {};
    ss = getSpreadsheet(ss);
    if (!ss) return createJsonResponse({ status: "error", message: "Google Sheet not accessible." }, callback);

    var evalSheet = getOrCreateSheet(ss, CONFIG.EVALUATIONS_SHEET || "Evaluations_CRISPR26");
    if (!evalSheet) return createJsonResponse({ status: "error", message: "Could not open Evaluations sheet." }, callback);

    setupEvaluationHeaders(evalSheet);

    var timestamp = formatISTDateTime(new Date());
    teamId = String(params.teamId || params.id || "").trim().toUpperCase();
    teamName = String(params.teamName || "").trim();
    var college = String(params.college || "").trim();
    track = String(params.track || "").trim();
    leaderName = String(params.leaderName || "").trim();
    // Derive judge identity strictly from the verified server session (prevents impersonation)
    if (authSession && authSession.role === "judge") {
      judgeId = String(authSession.judgeId || "").trim();
      judgeName = String(authSession.name || judgeId).trim();
    } else if (authSession && (authSession.role === "superadmin" || authSession.role === "admin")) {
      judgeId = String(params.judgeId || authSession.judgeId || "ADMIN").trim();
      judgeName = String(params.judgeName || authSession.name || "Admin").trim();
    } else {
      return createJsonResponse({ status: "unauthorized", message: "Verified judge session required." }, callback);
    }
    if (!judgeId) {
      return createJsonResponse({ status: "unauthorized", message: "Judge identity missing from session." }, callback);
    }

    round = String(params.round || "Round 1").trim();
    if (round !== "Round 1" && round !== "Round 2" && round !== "Round 3") {
      round = "Round 1";
    }
    leaderEmail = String(params.leaderEmail || params.leaderMail || params.email || "").trim();

    inno = parseFloat(params.innovationScore || params.innovation || 0);
    tech = parseFloat(params.technicalScore || params.technical || 0);
    exec = parseFloat(params.executionScore || params.execution || 0);
    defn = parseFloat(params.defenseScore || params.defense || 0);
    if (
      isNaN(inno) || inno < 0 || inno > 25 ||
      isNaN(tech) || tech < 0 || tech > 25 ||
      isNaN(exec) || exec < 0 || exec > 25 ||
      isNaN(defn) || defn < 0 || defn > 25
    ) {
      return createJsonResponse({ status: "error", message: "Scores must be numeric values between 0 and 25 per criterion." }, callback);
    }
    // Recompute total server-side (never trust client totalScore)
    totalScoreVal = Math.round((inno + tech + exec + defn) * 100) / 100;

    quickTags = String(params.quickTags || "").trim().slice(0, 200);
    feedback = String(params.feedback || "").trim().slice(0, 1000);

    if (!teamId) {
      return createJsonResponse({ status: "error", message: "Missing teamId for evaluation." }, callback);
    }

    var existingRows = evalSheet.getDataRange().getValues();

    // 🔒 STRICT ONE-TIME SUBMISSION ENFORCEMENT PER FACULTY EVALUATOR PER ROUND
    // Check if THIS specific faculty member has already entered marks for THIS team in THIS round
    for (var i = 1; i < existingRows.length; i++) {
      var rowTeamId = String(existingRows[i][1] || "").trim().toUpperCase();
      var rowJudgeId = String(existingRows[i][6] || "").trim().toUpperCase();
      var rowRound = String(existingRows[i][15] || "Round 1").trim().toUpperCase();
      if (rowTeamId === teamId && rowJudgeId === judgeId.toUpperCase() && rowRound === round.toUpperCase()) {
        var prevJudgeName = String(existingRows[i][7] || existingRows[i][6] || judgeName);
        var prevTime = String(existingRows[i][0] || "earlier");
        var prevScore = existingRows[i][12] || 0;
        Logger.log("⚠️ REJECTED: Team " + teamId + " marks already recorded for " + round + " by " + prevJudgeName + " at " + prevTime);
        return createJsonResponse({
          status: "already_evaluated",
          alreadyEvaluated: true,
          message: "STRICT ONE-TIME RULE: You (" + prevJudgeName + ") have already submitted marks for Team " + teamId + " in " + round + " (" + prevScore + "/100 on " + prevTime + "). Each faculty member can enter marks strictly only once per round and cannot modify submitted scores.",
          evaluatedBy: prevJudgeName,
          evaluatedAt: prevTime,
          totalScore: prevScore,
          round: round
        }, callback);
      }
    }

    var rowValues = [
      timestamp,
      sanitizeSheetCell(teamId),
      sanitizeSheetCell(teamName),
      sanitizeSheetCell(college),
      sanitizeSheetCell(track),
      sanitizeSheetCell(leaderName),
      sanitizeSheetCell(judgeId),
      sanitizeSheetCell(judgeName),
      inno,
      tech,
      exec,
      defn,
      totalScoreVal,
      sanitizeSheetCell(quickTags),
      sanitizeSheetCell(feedback),
      sanitizeSheetCell(round),
      sanitizeSheetCell(leaderEmail)
    ];

    evalSheet.appendRow(rowValues);
    Logger.log("✅ Appended new locked evaluation for " + teamId + " in " + round + " by " + judgeName);

    // 📊 Sync multi-round sheet (Round 1, Round 2, Round 3) and Final_Summary in exact schema
    try {
      syncRoundAndSummarySheets(ss, round, teamId, teamName, leaderName, leaderEmail, judgeId, totalScoreVal);
    } catch (rErr) {
      Logger.log("⚠️ Note syncing round sheet: " + rErr.toString());
    }

    // ⚡ Invalidate RAM cache so fresh evaluations are reflected immediately
    try {
      CacheService.getScriptCache().remove("cache_evaluations_v2");
    } catch (cErr) {}

  } finally {
    // ⚡ CRITICAL OPTIMIZATION: Release lock IMMEDIATELY so other 19 users don't wait!
    lock.releaseLock();
  }

  return createJsonResponse({
    status: "success",
    message: "Score (" + totalScoreVal + "/100 for " + round + ") successfully synchronized with CRISPR '26 jury sheet!",
    data: {
      teamId: teamId,
      judgeId: judgeId,
      round: round,
      totalScore: totalScoreVal,
      updated: updatedRowIndex > 0
    }
  }, callback);
}

function handleGetEvaluations(ss, params, callback, authSession) {
  try {
    params = params || {};
    var isAdminReader = authSession && (authSession.role === "superadmin" || authSession.role === "admin" || authSession.role === "coordinator" || authSession.role === "verifier");
    var isJudgeReader = authSession && authSession.role === "judge";

    if (!isAdminReader && !isJudgeReader) {
      return createJsonResponse({ status: "unauthorized", message: "Authentication required to read evaluations." }, callback);
    }

    var filterResultsForRole = function(respObj) {
      if (isAdminReader) return respObj;
      var ownJudgeId = String(authSession.judgeId || "").trim().toUpperCase();
      var ownRows = (respObj.data || []).filter(function(r) {
        return String(r.judgeId || "").trim().toUpperCase() === ownJudgeId;
      });
      return { status: "success", data: ownRows, total: ownRows.length };
    };

    // ⚡ ULTRA-FAST CLOUD RAM CACHE (<15ms)
    try {
      if (params.forceRefresh !== "true") {
        var cachedEvals = CacheService.getScriptCache().get("cache_evaluations_v2");
        if (cachedEvals) {
          return createJsonResponse(filterResultsForRole(JSON.parse(cachedEvals)), callback);
        }
      }
    } catch (cReadErr) {}

    ss = getSpreadsheet(ss);
    if (!ss) return createJsonResponse({ status: "error", message: "Google Sheet not accessible." }, callback);

    var evalSheet = ss.getSheetByName(CONFIG.EVALUATIONS_SHEET || "Evaluations_CRISPR26");
    if (!evalSheet || evalSheet.getLastRow() <= 1) {
      var emptyData = { status: "success", data: [], total: 0 };
      try { CacheService.getScriptCache().put("cache_evaluations_v2", JSON.stringify(emptyData), 60); } catch (e) {}
      return createJsonResponse(emptyData, callback);
    }

    var values = evalSheet.getDataRange().getValues();
    var results = [];

    for (var i = 1; i < values.length; i++) {
      var row = values[i];
      var teamId = String(row[1] || "").trim();
      if (!teamId) continue;

      var tags = [];
      if (row[13]) {
        tags = String(row[13]).split(",").map(function(s) { return s.trim(); }).filter(Boolean);
      }

      results.push({
        evaluatedAt: String(row[0] || ""),
        teamId: teamId,
        teamName: String(row[2] || ""),
        college: String(row[3] || ""),
        track: String(row[4] || ""),
        leaderName: String(row[5] || ""),
        judgeId: String(row[6] || ""),
        judgeName: String(row[7] || ""),
        scores: {
          innovation: parseFloat(row[8]) || 0,
          technical: parseFloat(row[9]) || 0,
          execution: parseFloat(row[10]) || 0,
          defense: parseFloat(row[11]) || 0
        },
        totalScore: parseFloat(row[12]) || 0,
        quickTags: tags,
        feedback: String(row[14] || ""),
        round: String(row[15] || "Round 1"),
        leaderEmail: String(row[16] || ""),
        syncedToCloud: true
      });
    }

    // ⚡ Strict descending order sort by totalScore
    results.sort(function(a, b) {
      return (b.totalScore || 0) - (a.totalScore || 0);
    });

    var fullResp = { status: "success", data: results, total: results.length };
    try {
      CacheService.getScriptCache().put("cache_evaluations_v2", JSON.stringify(fullResp), 60); // 1-minute TTL
    } catch (cPutErr) {}

    return createJsonResponse(filterResultsForRole(fullResp), callback);
  } catch (err) {
    Logger.log("❌ handleGetEvaluations error: " + err.toString());
    return createJsonResponse({ status: "error", message: "Failed to load evaluations." }, callback);
  }
}

// ─── MAIN ADMIN & EVALUATOR DATABASE HANDLERS ─────────────────────────
function validateMasterAdmin(userId, password) {
  var expectedUser = getSecret('ADMIN_USERNAME', '');
  var expectedPass = getSecret('ADMIN_PASSWORD', '');

  if (!expectedUser || !expectedPass || !userId || !password) return false;
  return constantTimeEquals(String(userId).trim().toLowerCase(), String(expectedUser).trim().toLowerCase()) &&
         constantTimeEquals(String(password).trim(), String(expectedPass).trim());
}

function handleAdminLogin(ss, params, callback) {
  params = params || {};
  var userId = String(params.userId || params.username || params.user || "").trim();
  var password = String(params.password || params.pass || params.adminKey || "").trim();

  var cache = CacheService.getScriptCache();
  var acctKey = "adm_fail_" + sha256Hex((userId || "passcode").toLowerCase());
  var globalKey = "adm_fail_global";
  var acctFails = parseInt(cache.get(acctKey) || "0", 10);
  var globalFails = parseInt(cache.get(globalKey) || "0", 10);
  if (acctFails >= 5 || globalFails >= 30) {
    return createJsonResponse({
      status: "rate_limited",
      message: "Too many failed login attempts. Please try again in 15 minutes."
    }, callback);
  }

  var configuredPasscode = getSecret('ADMIN_PASSCODE', '');
  var passcodeValid = Boolean(configuredPasscode && password && constantTimeEquals(password, configuredPasscode));
  var credentialsValid = validateMasterAdmin(userId, password);

  if (!credentialsValid && !passcodeValid) {
    cache.put(acctKey, String(acctFails + 1), 900);
    cache.put(globalKey, String(globalFails + 1), 900);
    return createJsonResponse({
      status: "unauthorized",
      message: "Invalid admin credentials."
    }, callback);
  }

  cache.remove(acctKey);
  var primaryEmail = getSecret('PRIMARY_ADMIN_EMAIL', '');
  var issued = issueServerSession({
    role: "superadmin",
    email: primaryEmail,
    name: "Chief Organizer & Admin",
    judgeId: "ADMIN"
  });
  return createJsonResponse({
    status: "success",
    message: "Admin authentication successful.",
    token: issued.token,
    expiresAt: issued.expiresAt,
    admin: {
      userId: userId || "admin",
      email: primaryEmail,
      name: "Chief Organizer & Admin",
      role: "superadmin",
      authenticatedAt: formatISTDateTime(new Date())
    }
  }, callback);
}

function handleGetEvaluators(ss, params, callback) {
  try {
    params = params || {};

    // ⚡ ULTRA-FAST CLOUD RAM CACHE (<15ms)
    try {
      if (params.forceRefresh !== "true") {
        var cachedEvaluators = CacheService.getScriptCache().get("cache_evaluators_v2");
        if (cachedEvaluators) {
          var parsed = JSON.parse(cachedEvaluators);
          if (params.activeOnly === "true" && Array.isArray(parsed.data)) {
            var activeOnlyList = parsed.data.filter(function(e) { return e.status === "ACTIVE"; });
            return createJsonResponse({ status: "success", data: activeOnlyList, total: activeOnlyList.length }, callback);
          }
          return createJsonResponse(parsed, callback);
        }
      }
    } catch (cReadErr) {}

    ss = getSpreadsheet(ss);
    if (!ss) return createJsonResponse({ status: "error", message: "Google Sheet not accessible." }, callback);

    var sheet = getOrCreateSheet(ss, CONFIG.EVALUATORS_SHEET || "Evaluators_CRISPR26");
    if (!sheet) return createJsonResponse({ status: "error", message: "Could not open Evaluators sheet." }, callback);

    setupEvaluatorHeaders(sheet);

    var values = sheet.getDataRange().getValues();
    var evaluators = [];

    for (var i = 1; i < values.length; i++) {
      var row = values[i];
      var id = String(row[0] || "").trim();
      if (!id) continue;

      var status = String(row[6] || "ACTIVE").trim().toUpperCase();

      evaluators.push({
        id: id,
        name: String(row[1] || "").trim(),
        role: String(row[2] || "").trim(),
        department: String(row[3] || "").trim(),
        assignedTrack: String(row[4] || "").trim(),
        // SECURITY: Never expose evaluator PINs or password hashes in list responses
        status: status,
        avatar: String(row[7] || "⚖️").trim(),
        createdAt: String(row[8] || ""),
        updatedAt: String(row[9] || "")
      });
    }

    var fullResp = {
      status: "success",
      data: evaluators,
      total: evaluators.length
    };

    try {
      CacheService.getScriptCache().put("cache_evaluators_v2", JSON.stringify(fullResp), 300); // 5-minute TTL
    } catch (cPutErr) {}

    if (params.activeOnly === "true") {
      evaluators = evaluators.filter(function(e) { return e.status === "ACTIVE"; });
    }

    return createJsonResponse({
      status: "success",
      data: evaluators,
      total: evaluators.length
    }, callback);
  } catch (err) {
    Logger.log("❌ handleGetEvaluators error: " + err.toString());
    return createJsonResponse({ status: "error", message: "Failed to load evaluators." }, callback);
  }
}

function handleAddEvaluator(ss, params, callback) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
  } catch (e) {
    return createJsonResponse({ status: "error", message: "Server busy, please retry." }, callback);
  }

  try {
    params = params || {};
    var authCheck = requireAuthorizedRequest(["superadmin", "admin"], params, null, params);
    var adminUser = String(params.adminUser || params.adminUserId || params.userId || "").trim();
    var adminPass = String(params.adminPassword || params.adminPass || params.password || "").trim();

    if (!authCheck.ok && !validateMasterAdmin(adminUser, adminPass)) {
      return createJsonResponse({ status: "unauthorized", message: "Unauthorized: Invalid admin credentials." }, callback);
    }

    ss = getSpreadsheet(ss);
    if (!ss) return createJsonResponse({ status: "error", message: "Google Sheet not accessible." }, callback);

    var sheet = getOrCreateSheet(ss, CONFIG.EVALUATORS_SHEET || "Evaluators_CRISPR26");
    if (!sheet) return createJsonResponse({ status: "error", message: "Could not open Evaluators sheet." }, callback);

    setupEvaluatorHeaders(sheet);

    var name = String(params.name || params.evaluatorName || "").trim();
    if (!name) {
      return createJsonResponse({ status: "error", message: "Evaluator full name is required." }, callback);
    }

    var id = String(params.id || params.evaluatorId || "").trim().toUpperCase();
    if (!id) {
      var initials = name.split(" ").map(function(w) { return w.charAt(0); }).join("").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 4);
      var suffix = Utilities.getUuid().replace(/-/g, "").slice(0, 4).toUpperCase();
      id = "JURY-" + (initials || "EVAL") + suffix;
    }

    var role = String(params.role || "Faculty Evaluator").trim();
    var department = String(params.department || "Dept. of Medical Biotechnology").trim();
    var track = String(params.assignedTrack || params.track || "All Tracks / Cross-Domain").trim();
    var pin = String(params.pin || params.password || "").trim();
    if (pin.length < 6) {
      return createJsonResponse({ status: "error", message: "Evaluator PIN must be at least 6 characters." }, callback);
    }
    var pinSalt = Utilities.getUuid().replace(/-/g, "").slice(0, 16);
    var storedPinHash = hashEvaluatorPin(pin, pinSalt);
    var avatar = String(params.avatar || "⚖️").trim();
    var now = formatISTDateTime(new Date());

    var existingData = sheet.getDataRange().getValues();
    var foundRowIndex = -1;

    for (var r = 1; r < existingData.length; r++) {
      if (String(existingData[r][0] || "").trim().toUpperCase() === id) {
        foundRowIndex = r + 1;
        break;
      }
    }

    var rowValues = [
      sanitizeSheetCell(id),
      sanitizeSheetCell(name),
      sanitizeSheetCell(role),
      sanitizeSheetCell(department),
      sanitizeSheetCell(track),
      storedPinHash,
      "ACTIVE",
      avatar,
      foundRowIndex > 0 ? (existingData[foundRowIndex - 1][8] || now) : now,
      now
    ];

    if (foundRowIndex > 0) {
      sheet.getRange(foundRowIndex, 1, 1, rowValues.length).setValues([rowValues]);
      bumpEvaluatorSessionVersion(id);
      Logger.log("✅ Updated evaluator row for " + id + " (previous sessions invalidated).");
    } else {
      sheet.appendRow(rowValues);
      Logger.log("✅ Appended new evaluator " + id + " to Evaluators_CRISPR26.");
    }

    // ⚡ Invalidate RAM cache so fresh evaluators are reflected instantly
    try { CacheService.getScriptCache().remove("cache_evaluators_v2"); } catch (cErr) {}

    return createJsonResponse({
      status: "success",
      message: "Evaluator " + name + " (" + id + ") successfully saved!",
      data: {
        id: id,
        name: name,
        role: role,
        department: department,
        assignedTrack: track,
        status: "ACTIVE",
        avatar: avatar,
        updated: foundRowIndex > 0
      }
    }, callback);

  } finally {
    lock.releaseLock();
  }
}

function handleDeleteEvaluator(ss, params, callback) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
  } catch (e) {
    return createJsonResponse({ status: "error", message: "Server busy, please retry." }, callback);
  }

  try {
    params = params || {};
    var authCheck = requireAuthorizedRequest(["superadmin", "admin"], params, null, params);
    var adminUser = String(params.adminUser || params.adminUserId || params.userId || "").trim();
    var adminPass = String(params.adminPassword || params.adminPass || params.password || "").trim();

    if (!authCheck.ok && !validateMasterAdmin(adminUser, adminPass)) {
      return createJsonResponse({ status: "unauthorized", message: "Unauthorized: Invalid admin credentials." }, callback);
    }

    var evaluatorId = String(params.evaluatorId || params.id || "").trim().toUpperCase();
    if (!evaluatorId) {
      return createJsonResponse({ status: "error", message: "Missing evaluatorId to delete." }, callback);
    }

    ss = getSpreadsheet(ss);
    if (!ss) return createJsonResponse({ status: "error", message: "Google Sheet not accessible." }, callback);

    var sheet = ss.getSheetByName(CONFIG.EVALUATORS_SHEET || "Evaluators_CRISPR26");
    if (!sheet || sheet.getLastRow() <= 1) {
      return createJsonResponse({ status: "not_found", message: "Evaluators sheet is empty or not found." }, callback);
    }

    var values = sheet.getDataRange().getValues();
    var deletedName = "";
    var deletedRowIndex = -1;

    for (var i = 1; i < values.length; i++) {
      if (String(values[i][0] || "").trim().toUpperCase() === evaluatorId) {
        deletedName = String(values[i][1] || evaluatorId);
        deletedRowIndex = i + 1;
        break;
      }
    }

    if (deletedRowIndex > 0) {
      sheet.deleteRow(deletedRowIndex);
      bumpEvaluatorSessionVersion(evaluatorId);
      Logger.log("✅ Deleted evaluator " + evaluatorId + " and invalidated active sessions.");

      // ⚡ Invalidate RAM cache so deletion reflects instantly
      try { CacheService.getScriptCache().remove("cache_evaluators_v2"); } catch (cErr) {}

      return createJsonResponse({
        status: "success",
        message: "Evaluator " + deletedName + " (" + evaluatorId + ") has been permanently deleted from Google Sheets database.",
        deletedId: evaluatorId
      }, callback);
    } else {
      return createJsonResponse({
        status: "not_found",
        message: "Evaluator with ID '" + evaluatorId + "' was not found in the database."
      }, callback);
    }

  } finally {
    lock.releaseLock();
  }
}

/**
 * Verifies faculty judge credentials securely against the Evaluators_CRISPR26 sheet or preset registry.
 * Validates judge ID/name and confidential PIN with lockout and admin override support.
 */
function handleVerifyEvaluatorLogin(ss, params, callback) {
  try {
    params = params || {};
    var judgeId = String(params.judgeId || params.id || params.username || params.evaluatorId || "").trim();
    var pin = String(params.pin || params.password || "").trim();

    if (!judgeId || !pin) {
      return createJsonResponse({
        status: "error",
        message: "Judge ID and confidential PIN are required for login."
      }, callback);
    }

    ss = getSpreadsheet(ss);
    if (!ss) return createJsonResponse({ status: "error", message: "Google Sheet not accessible." }, callback);

    var sheet = ss.getSheetByName(CONFIG.EVALUATORS_SHEET || "Evaluators_CRISPR26");
    if (!sheet || sheet.getLastRow() <= 1) {
      return createJsonResponse({ status: "error", message: "Evaluators registry not configured in Google Sheets." }, callback);
    }

    // Rate-limit failed judge login attempts per judgeId
    var rateKey = "eval_fail_" + sha256Hex(judgeId.toUpperCase());
    var cache = CacheService.getScriptCache();
    var failCount = parseInt(cache.get(rateKey) || "0", 10);
    if (failCount >= 5) {
      return createJsonResponse({ status: "error", message: "Too many failed attempts. Try again in 10 minutes." }, callback);
    }

    var values = sheet.getDataRange().getValues();
    var match = null;

    for (var i = 1; i < values.length; i++) {
      var row = values[i];
      var rId = String(row[0] || "").trim();
      var rName = String(row[1] || "").trim();

      if (rId.toUpperCase() === judgeId.toUpperCase() || rName.toLowerCase() === judgeId.toLowerCase()) {
        match = {
          rowIndex: i + 1,
          id: rId,
          name: rName,
          role: String(row[2] || "Faculty Evaluator").trim(),
          department: String(row[3] || "SIMATS Engineering").trim(),
          assignedTrack: String(row[4] || "All Tracks").trim(),
          pinStored: String(row[5] || "").trim(),
          status: String(row[6] || "ACTIVE").trim().toUpperCase(),
          avatar: String(row[7] || "⚖️").trim()
        };
        break;
      }
    }

    if (!match) {
      cache.put(rateKey, String(failCount + 1), 600);
      return createJsonResponse({
        status: "error",
        message: "Invalid judge credentials."
      }, callback);
    }

    if (match.status === "REVOKED") {
      cache.put(rateKey, String(failCount + 1), 600);
      return createJsonResponse({
        status: "error",
        message: "Invalid judge credentials."
      }, callback);
    }

    if (match.pinStored.indexOf("pbkdf2-sha256$") !== 0) {
      return createJsonResponse({
        status: "error",
        message: "Password reset required: contact the organizer to upgrade this evaluator account to PBKDF2."
      }, callback);
    }

    // SECURITY: Strictly hashed PIN verification only (no plaintext fallback or ADMIN_PASSCODE impersonation)
    var pinMatched = verifyEvaluatorPinHash(match.pinStored, pin);

    if (!pinMatched) {
      cache.put(rateKey, String(failCount + 1), 600);
      return createJsonResponse({
        status: "error",
        message: "Invalid judge credentials."
      }, callback);
    }

    cache.remove(rateKey);

    var issued = issueServerSession({
      role: "judge",
      email: "",
      name: match.name,
      judgeId: match.id,
      assignedTrack: match.assignedTrack
    });

    return createJsonResponse({
      status: "success",
      message: "Welcome, " + match.name + "! Faculty credentials verified successfully.",
      token: issued.token,
      expiresAt: issued.expiresAt,
      profile: {
        id: match.id,
        name: match.name,
        role: match.role,
        department: match.department,
        assignedTrack: match.assignedTrack,
        avatar: match.avatar
      }
    }, callback);

  } catch (err) {
    Logger.log("❌ handleVerifyEvaluatorLogin error: " + err.toString());
    return createJsonResponse({ status: "error", message: "Unable to verify evaluator credentials." }, callback);
  }
}

/**
 * One-time admin maintenance function to hash any legacy plaintext evaluator PIN rows
 * or mark empty/short rows as RESET_REQUIRED. Run manually from the Apps Script Editor.
 */
function migrateLegacyEvaluatorPins() {
  var ss = getSpreadsheet();
  if (!ss) throw new Error("Spreadsheet unavailable.");
  var sheet = ss.getSheetByName(CONFIG.EVALUATORS_SHEET || "Evaluators_CRISPR26");
  if (!sheet || sheet.getLastRow() <= 1) return { migrated: 0, flagged: 0 };
  var values = sheet.getDataRange().getValues();
  var migrated = 0;
  var flagged = 0;
  for (var i = 1; i < values.length; i++) {
    var stored = String(values[i][5] || "").trim();
    var evalId = String(values[i][0] || "").trim();
    if (!evalId || stored.indexOf("pbkdf2-sha256$") === 0) continue;
    // Fast legacy sha256$ hashes cannot be reversed safely -> force admin reset
    if (stored.indexOf("sha256$") === 0 || stored.length < 6) {
      sheet.getRange(i + 1, 6).setValue("RESET_REQUIRED");
      sheet.getRange(i + 1, 7).setValue("REVOKED");
      bumpEvaluatorSessionVersion(evalId);
      flagged++;
    } else {
      var salt = Utilities.getUuid().replace(/-/g, "").slice(0, 16);
      sheet.getRange(i + 1, 6).setValue(hashEvaluatorPin(stored, salt, EVALUATOR_PBKDF2_ITERATIONS));
      bumpEvaluatorSessionVersion(evalId);
      migrated++;
    }
  }
  try { CacheService.getScriptCache().remove("cache_evaluators_v2"); } catch (e) {}
  Logger.log("Evaluator PIN PBKDF2 migration complete: migrated=" + migrated + ", resetRequired=" + flagged);
  return { migrated: migrated, flagged: flagged };
}

// ─── ADMIN AUTHORIZED EMAIL & SERVER-SIDE OTP HANDLERS ───────────────
function getAuthorizedAdminEmails() {
  var configured = getSecret('AUTHORIZED_ADMIN_EMAILS', '');
  var primary = getSecret('PRIMARY_ADMIN_EMAIL', '').toLowerCase();
  var list = primary ? [primary] : [];
  if (configured) {
    var parts = configured.split(',');
    for (var i = 0; i < parts.length; i++) {
      var cleaned = parts[i].trim().toLowerCase();
      if (cleaned && list.indexOf(cleaned) === -1) list.push(cleaned);
    }
  }
  return list;
}

function isAuthorizedAdminEmail(email) {
  if (!email) return false;
  var clean = String(email).trim().toLowerCase();
  var allowlist = getAuthorizedAdminEmails();
  for (var i = 0; i < allowlist.length; i++) {
    // STRICT EXACT MATCH ONLY (never startsWith)
    if (clean === allowlist[i]) {
      return true;
    }
  }
  return false;
}

function handleSendAdminOtp(ss, params, callback) {
  params = params || {};
  var email = String(params.email || "").trim().toLowerCase();
  var name = String(params.name || "Organizer").trim().slice(0, 80);

  var neutralResponse = {
    status: "success",
    message: "If this email is authorized, a 6-digit security code has been dispatched."
  };

  if (!email || email.indexOf("@") === -1) {
    return createJsonResponse(neutralResponse, callback);
  }

  var cache = CacheService.getScriptCache();
  var nowMs = new Date().getTime();
  var globalKey = "otp_global_rl";
  var globalCount = parseInt(cache.get(globalKey) || "0", 10);
  if (globalCount >= 60) {
    return createJsonResponse({
      status: "rate_limited",
      retryAfterSec: 900,
      message: "Too many OTP requests across the portal. Please wait 15 minutes or sign in with Google."
    }, callback);
  }

  var emailHash = sha256Hex(email);
  var lockKey = "otp_lock_" + emailHash;
  var lockUntilRaw = cache.get(lockKey);
  if (lockUntilRaw) {
    var lockUntilMs = parseInt(lockUntilRaw, 10) || (nowMs + 900 * 1000);
    var lockRemSec = Math.max(1, Math.ceil((lockUntilMs - nowMs) / 1000));
    if (lockUntilMs > nowMs) {
      return createJsonResponse({
        status: "otp_locked",
        locked: true,
        retryAfterSec: lockRemSec,
        message: "Email OTP is temporarily hidden for " + Math.ceil(lockRemSec / 60) + " min due to repeated requests (>5). Please sign in with Google."
      }, callback);
    }
  }

  // Sliding windows per email hash: max 2 OTPs per 60s, max 5 OTPs per 15 min (6th locks for 15 min)
  var histKey = "otp_hist_" + emailHash;
  var hist = [];
  try {
    var rawHist = cache.get(histKey);
    if (rawHist) {
      var parsedHist = JSON.parse(rawHist);
      if (Array.isArray(parsedHist)) hist = parsedHist;
    }
  } catch (e) {
    hist = [];
  }
  var cutoff15m = nowMs - 900 * 1000;
  var cutoff1m = nowMs - 60 * 1000;
  var recent15m = hist.filter(function(ts) { return typeof ts === "number" && ts >= cutoff15m; });
  var recent1m = recent15m.filter(function(ts) { return ts >= cutoff1m; });

  if (recent15m.length >= 5) {
    var newLockUntil = nowMs + 900 * 1000;
    cache.put(lockKey, String(newLockUntil), 900);
    cache.put(histKey, JSON.stringify(recent15m), 900);
    return createJsonResponse({
      status: "otp_locked",
      locked: true,
      retryAfterSec: 900,
      message: "Email OTP temporarily disabled for 15 minutes (more than 5 OTPs requested). Please sign in with Google."
    }, callback);
  }

  if (recent1m.length >= 2) {
    var oldestInMin = recent1m[0];
    var waitSec = Math.max(1, Math.ceil((oldestInMin + 60 * 1000 - nowMs) / 1000));
    return createJsonResponse({
      status: "rate_limited",
      retryAfterSec: waitSec,
      message: "OTP limit reached (max 2 per minute). Please wait " + waitSec + "s before requesting again."
    }, callback);
  }

  recent15m.push(nowMs);
  cache.put(histKey, JSON.stringify(recent15m), 900);
  cache.put(globalKey, String(globalCount + 1), 900);

  // Prevent user enumeration: never reveal whether the email is on the allowlist
  if (!isAuthorizedAdminEmail(email)) {
    return createJsonResponse(neutralResponse, callback);
  }

  // ALWAYS generate OTP strictly on the server (ignore any caller-provided otp)
  var otp = generateSecureNumericOtp(6);
  var otpSalt = Utilities.getUuid().replace(/-/g, "").slice(0, 16);
  var otpHash = sha256Hex(getSecret('SESSION_SECRET', '') + ":" + otpSalt + ":" + email + ":" + otp);
  var expiresAt = new Date().getTime() + 5 * 60 * 1000;

  // Invalidate any prior OTP immediately by overwriting storeKey
  cache.put("otp_store_" + emailHash, JSON.stringify({
    salt: otpSalt,
    hash: otpHash,
    expiresAt: expiresAt,
    attempts: 0
  }), 300);

  try {
    var subject = "CRISPR '26 Organizer Terminal - Security Access Code";
    var body = "Dear " + name + ",\n\n" +
               "Your One-Time Passcode (OTP) to access the CRISPR '26 / SYNORA '26 Organizer Desk is:\n\n" +
               otp + "\n\n" +
               "This code is valid for 5 minutes and can only be used once. If you did not request this login, please notify the Chief Organizer immediately.\n\n" +
               "SIMATS Engineering · Department of Medical Biotechnology\nChennai, India.";

    MailApp.sendEmail({
      to: email,
      subject: subject,
      body: body
    });

    return createJsonResponse(neutralResponse, callback);
  } catch (mailErr) {
    Logger.log("❌ handleSendAdminOtp mail dispatch failed.");
    return createJsonResponse({
      status: "error",
      message: "Failed to dispatch security code email."
    }, callback);
  }
}

function handleVerifyAdminOtp(ss, params, callback) {
  params = params || {};
  var email = String(params.email || "").trim().toLowerCase();
  var enteredOtp = String(params.otp || "").replace(/\D/g, "").trim();

  if (!isAuthorizedAdminEmail(email) || enteredOtp.length !== 6) {
    return createJsonResponse({
      status: "unauthorized",
      message: "Invalid or expired verification code."
    }, callback);
  }

  var cache = CacheService.getScriptCache();
  var storeKey = "otp_store_" + sha256Hex(email);
  var raw = cache.get(storeKey);
  if (!raw) {
    return createJsonResponse({
      status: "error",
      message: "Invalid or expired verification code."
    }, callback);
  }

  var record = JSON.parse(raw);
  if (new Date().getTime() > record.expiresAt) {
    cache.remove(storeKey);
    return createJsonResponse({
      status: "error",
      message: "Invalid or expired verification code."
    }, callback);
  }

  if ((record.attempts || 0) >= 5) {
    cache.remove(storeKey);
    return createJsonResponse({
      status: "error",
      message: "Maximum verification attempts exceeded. Please request a new code."
    }, callback);
  }

  var expectedHash = sha256Hex(getSecret('SESSION_SECRET', '') + ":" + record.salt + ":" + email + ":" + enteredOtp);
  if (!constantTimeEquals(expectedHash, record.hash)) {
    record.attempts = (record.attempts || 0) + 1;
    cache.put(storeKey, JSON.stringify(record), Math.max(10, Math.floor((record.expiresAt - new Date().getTime()) / 1000)));
    return createJsonResponse({
      status: "error",
      message: "Invalid or expired verification code."
    }, callback);
  }

  // Consume OTP immediately to prevent replay/reuse
  cache.remove(storeKey);

  var primaryEmail = getSecret('PRIMARY_ADMIN_EMAIL', '').toLowerCase();
  var role = (primaryEmail && email === primaryEmail) ? "superadmin" : "coordinator";
  var issued = issueServerSession({
    role: role,
    email: email,
    name: role === "superadmin" ? "Chief Organizer" : "Authorized Organizer",
    judgeId: ""
  });

  return createJsonResponse({
    status: "success",
    message: "Verified successfully.",
    token: issued.token,
    expiresAt: issued.expiresAt,
    session: {
      email: email,
      role: role,
      name: issued.session.name
    }
  }, callback);
}

// ─── PRIVATE RECEIPT DRIVE HELPERS (RESTRICTED, NO PUBLIC LINKS) ─────
var ALLOWED_RECEIPT_MIMES = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "application/pdf": "pdf"
};
var MAX_RECEIPT_BYTES = 5 * 1024 * 1024; // 5 MB max

function detectAllowedFileMime(bytes) {
  if (!bytes || bytes.length < 12) return null;
  var b0 = bytes[0] & 0xff, b1 = bytes[1] & 0xff, b2 = bytes[2] & 0xff, b3 = bytes[3] & 0xff, b4 = bytes[4] & 0xff;
  if (b0 === 0x89 && b1 === 0x50 && b2 === 0x4e && b3 === 0x47) return "image/png";
  if (b0 === 0xff && b1 === 0xd8 && b2 === 0xff) return "image/jpeg";
  if (b0 === 0x52 && b1 === 0x49 && b2 === 0x46 && b3 === 0x46 &&
      (bytes[8] & 0xff) === 0x57 && (bytes[9] & 0xff) === 0x45 &&
      (bytes[10] & 0xff) === 0x42 && (bytes[11] & 0xff) === 0x50) return "image/webp";
  if (b0 === 0x25 && b1 === 0x50 && b2 === 0x44 && b3 === 0x46 && b4 === 0x2d) return "application/pdf";
  return null;
}

function getOrCreatePrivateReceiptsFolder() {
  var props = PropertiesService.getScriptProperties();
  var folderId = props.getProperty("RECEIPT_FOLDER_ID");
  var folder;
  if (folderId) {
    folder = DriveApp.getFolderById(folderId);
  } else {
    var folders = DriveApp.getFoldersByName(CONFIG.DRIVE_FOLDER_NAME);
    folder = folders.hasNext() ? folders.next() : DriveApp.createFolder(CONFIG.DRIVE_FOLDER_NAME);
    props.setProperty("RECEIPT_FOLDER_ID", folder.getId());
  }
  // Enforce RESTRICTED sharing every time (NEVER ANYONE_WITH_LINK, NEVER getRootFolder fallback!)
  folder.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE);
  return folder;
}

/**
 * Manual maintenance helper: run once from Apps Script Editor to revoke public
 * link access from the receipts folder AND every existing file inside it.
 */
function lockDownExistingReceiptsFolder() {
  var rootFolder = getOrCreatePrivateReceiptsFolder();
  var seenFolders = {};
  var ownerEmail = "";
  try {
    ownerEmail = String(Session.getActiveUser().getEmail() || "").trim().toLowerCase();
  } catch (e) {}

  var stats = {
    foldersLocked: 0,
    filesChecked: 0,
    publicLinksFound: 0,
    explicitSharesRevoked: 0,
    errors: 0
  };

  function revokeItemShares(item, isFolder) {
    try {
      var access = item.getSharingAccess();
      if (access !== DriveApp.Access.PRIVATE) {
        stats.publicLinksFound++;
      }
      item.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE);

      var viewers = item.getViewers ? item.getViewers() : [];
      for (var v = 0; v < viewers.length; v++) {
        var ve = String(viewers[v].getEmail() || "").trim().toLowerCase();
        if (ve && ve !== ownerEmail) {
          item.removeViewer(viewers[v]);
          stats.explicitSharesRevoked++;
        }
      }
      var editors = item.getEditors ? item.getEditors() : [];
      for (var ed = 0; ed < editors.length; ed++) {
        var ee = String(editors[ed].getEmail() || "").trim().toLowerCase();
        if (ee && ee !== ownerEmail) {
          item.removeEditor(editors[ed]);
          stats.explicitSharesRevoked++;
        }
      }
      if (isFolder) stats.foldersLocked++;
      else stats.filesChecked++;
    } catch (itemErr) {
      stats.errors++;
    }
  }

  function walkFolder(folder) {
    var fid = folder.getId();
    if (seenFolders[fid]) return;
    seenFolders[fid] = true;
    revokeItemShares(folder, true);

    var files = folder.getFiles();
    while (files.hasNext()) {
      revokeItemShares(files.next(), false);
    }
    var subfolders = folder.getFolders();
    while (subfolders.hasNext()) {
      walkFolder(subfolders.next());
    }
  }

  walkFolder(rootFolder);
  Logger.log(
    "Drive lockdown complete: folders=" + stats.foldersLocked +
    ", files=" + stats.filesChecked +
    ", previouslyNonPrivate=" + stats.publicLinksFound +
    ", explicitSharesRevoked=" + stats.explicitSharesRevoked +
    ", errors=" + stats.errors
  );
  return stats;
}

function saveReceiptToDrive(base64Data, fileName, teamId) {
  if (!base64Data || typeof base64Data !== "string") {
    return "";
  }

  var declaredMime = "";
  var dataMatch = base64Data.match(/^data:([^;]+);base64,/i);
  if (dataMatch && dataMatch[1]) {
    declaredMime = String(dataMatch[1]).toLowerCase().trim();
  }
  var cleanBase64 = base64Data.replace(/^data:[^;]+;base64,/i, "").replace(/\s+/g, "");
  if (!cleanBase64 || cleanBase64.length > Math.ceil((MAX_RECEIPT_BYTES * 4) / 3) + 16) {
    throw new Error("Receipt file exceeds 5 MB limit or is empty.");
  }

  var decoded = Utilities.base64Decode(cleanBase64);
  if (!decoded || decoded.length <= 0 || decoded.length > MAX_RECEIPT_BYTES) {
    throw new Error("Receipt file size out of allowed bounds (max 5 MB).");
  }

  var detectedMime = detectAllowedFileMime(decoded);
  if (!detectedMime || !ALLOWED_RECEIPT_MIMES[detectedMime]) {
    throw new Error("Rejected unsupported or disguised file type.");
  }
  if (declaredMime && declaredMime !== detectedMime) {
    throw new Error("Declared file MIME type does not match actual file signature.");
  }

  // Fail closed: never fall back to DriveApp.getRootFolder()
  var folder = getOrCreatePrivateReceiptsFolder();
  var safeTeamId = String(teamId || "receipt").toUpperCase().replace(/[^A-Z0-9-]/g, "").slice(0, 24) || "receipt";
  var safeExt = ALLOWED_RECEIPT_MIMES[detectedMime];
  var randId = Utilities.getUuid().replace(/-/g, "").slice(0, 12);
  var safeFileName = safeTeamId + "_" + randId + "." + safeExt;
  var blob = Utilities.newBlob(decoded, detectedMime, safeFileName);
  var file = folder.createFile(blob);
  file.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE);
  return file.getUrl();
}

// ─── SERVER-SIDE REGISTRATION GATE HELPERS (FAIL-CLOSED) ─────────────
function normalizeUtrCode_(val) {
  return String(val || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function checkRegistrationGateFromSupabase_() {
  // 1. Instant local emergency kill-switch via Script Properties (0ms, zero network)
  var forceClosed = getSecret('REGISTRATIONS_FORCE_CLOSED', '');
  if (forceClosed && String(forceClosed).toLowerCase() === 'true') {
    return {
      open: false,
      reason: 'EMERGENCY_LOCK',
      message: 'Registrations are officially locked by the organizer. No new submissions are accepted.'
    };
  }

  // 2. Short 5-second cache stops spam floods while reacting almost instantly to close toggle
  var cache = null;
  var cacheKey = 'reg_gate_status_v1';
  try {
    cache = CacheService.getScriptCache();
    var cached = cache.get(cacheKey);
    if (cached) {
      var parsedCache = JSON.parse(cached);
      if (parsedCache && typeof parsedCache.open === 'boolean') return parsedCache;
    }
  } catch (cacheErr) {}

  var sbUrl = getSecret('SUPABASE_URL', '').replace(/\/+$/, '');
  var sbAnonKey = getSecret('SUPABASE_ANON_KEY', '');
  if (!sbUrl || !sbAnonKey) {
    // Explicit opt-out only for controlled local staging tests; default is FAIL-CLOSED.
    if (String(getSecret('ALLOW_LEGACY_UNCHECKED_REGISTER', '')).toLowerCase() === 'true') {
      return { open: true, reason: 'LEGACY_OPT_OUT', message: 'Registrations open (legacy mode).' };
    }
    return {
      open: false,
      reason: 'GATE_UNCONFIGURED',
      message: 'Registration gate verification is not configured on the mail server. Please contact the organizer.'
    };
  }

  try {
    var resp = UrlFetchApp.fetch(sbUrl + '/rest/v1/rpc/get_registration_gate_status', {
      method: 'post',
      contentType: 'application/json',
      headers: {
        apikey: sbAnonKey,
        Authorization: 'Bearer ' + sbAnonKey
      },
      payload: '{}',
      muteHttpExceptions: true
    });
    var code = resp.getResponseCode();
    if (code < 200 || code >= 300) {
      Logger.log('⚠️ Registration gate RPC returned HTTP ' + code);
      return {
        open: false,
        reason: 'GATE_UNAVAILABLE',
        message: 'Could not verify live registration status. Please retry shortly.'
      };
    }
    var data = JSON.parse(resp.getContentText() || '{}');
    var statusObj = {
      open: data && data.open === true,
      reason: String((data && data.reason) || (data && data.open === true ? 'OPEN' : 'MANUALLY_CLOSED')),
      message: String((data && data.message) || 'Registrations are officially closed by the organizer.')
    };
    if (cache) {
      try { cache.put(cacheKey, JSON.stringify(statusObj), 5); } catch (e2) {}
    }
    return statusObj;
  } catch (err) {
    Logger.log('⚠️ Registration gate check failed closed: ' + err.toString());
    return {
      open: false,
      reason: 'GATE_UNAVAILABLE',
      message: 'Could not verify live registration status. Please retry shortly.'
    };
  }
}

function verifySupabaseUserJwt_(accessToken) {
  var token = String(accessToken || '').trim();
  if (!token) return '';
  var sbUrl = getSecret('SUPABASE_URL', '').replace(/\/+$/, '');
  var sbAnonKey = getSecret('SUPABASE_ANON_KEY', '');
  if (!sbUrl || !sbAnonKey) return '';
  try {
    var resp = UrlFetchApp.fetch(sbUrl + '/auth/v1/user', {
      method: 'get',
      headers: {
        apikey: sbAnonKey,
        Authorization: 'Bearer ' + token
      },
      muteHttpExceptions: true
    });
    if (resp.getResponseCode() !== 200) return '';
    var user = JSON.parse(resp.getContentText() || '{}');
    return String((user && user.email) || '').trim().toLowerCase();
  } catch (err) {
    return '';
  }
}

// ─── REGISTRATION POST HANDLER ───────────────────────────────────────
function handleRegistration(ss, params, e, postJson) {
  params = params || {};

  // 0. Check Admin bypass strictly via server-verified session/key
  var adminAuth = requireAuthorizedRequest(['superadmin', 'admin'], params, e, postJson);
  var isVerifiedAdmin = Boolean(adminAuth && adminAuth.ok);

  // 0a. HARD FAIL-CLOSED REGISTRATION GATE (blocks direct curl/Postman POSTs even when closed!)
  if (!isVerifiedAdmin) {
    var gate = checkRegistrationGateFromSupabase_();
    if (!gate.open) {
      Logger.log('🔒 Blocked registration attempt while gate closed (' + gate.reason + ').');
      return createJsonResponse({
        status: 'closed',
        code: gate.reason,
        message: 'REGISTRATIONS_CLOSED: ' + (gate.message || 'Registrations are officially closed by the organizer.')
      });
    }
  }

  // 0b. Optional / enforced Google OAuth JWT verification against Supabase Auth
  var suppliedJwt = String(params.accessToken || params.supabaseAccessToken || '').trim();
  var verifiedJwtEmail = '';
  var requireJwt = String(getSecret('REQUIRE_SUPABASE_JWT_ON_REGISTER', '')).toLowerCase() === 'true';
  if (!isVerifiedAdmin && (suppliedJwt || requireJwt)) {
    verifiedJwtEmail = verifySupabaseUserJwt_(suppliedJwt);
    if (!verifiedJwtEmail) {
      return createJsonResponse({
        status: 'unauthorized',
        code: 'INVALID_SESSION',
        message: 'Verified Google sign-in session is required to register.'
      });
    }
  }

  // 0c. Rate limiting for non-admin callers (prevents scripted spam)
  if (!isVerifiedAdmin) {
    try {
      var rlCache = CacheService.getScriptCache();
      var globalKey = 'reg_rl_global';
      var globalHits = parseInt(rlCache.get(globalKey) || '0', 10) + 1;
      if (globalHits > 80) {
        return createJsonResponse({
          status: 'error',
          code: 'RATE_LIMITED',
          message: 'Registration server is busy. Please wait a minute and retry.'
        });
      }
      rlCache.put(globalKey, String(globalHits), 60);

      var rlEmail = (verifiedJwtEmail || String(params.leaderEmail || params.teamLeaderMail || '')).trim().toLowerCase();
      if (rlEmail) {
        var emailKey = 'reg_rl_em_' + sha256Hex(rlEmail).slice(0, 24);
        var emailHits = parseInt(rlCache.get(emailKey) || '0', 10) + 1;
        if (emailHits > 3) {
          return createJsonResponse({
            status: 'error',
            code: 'RATE_LIMITED',
            message: 'Too many registration attempts for this email. Please wait a few minutes.'
          });
        }
        rlCache.put(emailKey, String(emailHits), 300);
      }
    } catch (rlErr) {}
  }

  if (!params.teamName && !params.leaderName && !params.teamLeaderName && !params.leaderEmail) {
    Logger.log("ℹ️ handleRegistration called without registration data.");
    return createJsonResponse({ status: "ready", message: "handleRegistration endpoint is ready." });
  }

  // 0d. Validate mandatory leader email & JWT email match
  var rawLeaderEmail = String(params.leaderEmail || params.teamLeaderMail || "").trim().toLowerCase();
  if (verifiedJwtEmail) {
    if (rawLeaderEmail && rawLeaderEmail !== verifiedJwtEmail) {
      return createJsonResponse({
        status: 'unauthorized',
        code: 'LEADER_EMAIL_MISMATCH',
        message: 'Team Leader email must match your verified Google account.'
      });
    }
    rawLeaderEmail = verifiedJwtEmail;
  }
  if (!rawLeaderEmail || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(rawLeaderEmail)) {
    return createJsonResponse({
      status: 'error',
      code: 'INVALID_EMAIL',
      message: 'A valid Team Leader email address is required.'
    });
  }

  // 0e. Pre-upload Drive attachments OUTSIDE ScriptLock so slow Drive I/O (1-4s each)
  //     never stalls concurrent check-ins, evaluations, or registration Sheet writes!
  var requestedTeamIdPre = String(params.teamId || "").trim().toUpperCase();
  var uploadLabelId = /^SYN26-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(requestedTeamIdPre) ? requestedTeamIdPre : "PENDING";
  var receiptDriveUrl = "";
  if (params.fileData && typeof params.fileData === "string" && params.fileData.length > 50) {
    try {
      receiptDriveUrl = saveReceiptToDrive(params.fileData, params.fileName || (uploadLabelId + "_receipt.jpg"), uploadLabelId);
    } catch (e) {
      Logger.log("Receipt upload rejected for team " + uploadLabelId);
      receiptDriveUrl = "Upload rejected or private folder unavailable";
    }
  }
  var idCardDriveUrl = "";
  if (params.idCardData && typeof params.idCardData === "string" && params.idCardData.length > 50) {
    try {
      idCardDriveUrl = saveReceiptToDrive(params.idCardData, params.idCardName || (uploadLabelId + "_college_id.jpg"), uploadLabelId);
    } catch (e) {
      Logger.log("ID card upload rejected for team " + uploadLabelId);
      idCardDriveUrl = "ID upload rejected or private folder unavailable";
    }
  }
  // Support Supabase Storage reference paths sent by async sync-worker (no Base64 payload)
  if (!receiptDriveUrl && params.receiptStoragePath) {
    receiptDriveUrl = "supabase://receipts/" + String(params.receiptStoragePath).slice(0, 200);
  }
  if (!idCardDriveUrl && params.idCardStoragePath) {
    idCardDriveUrl = "supabase://receipts/" + String(params.idCardStoragePath).slice(0, 200);
  }

  // 0f. Serialize concurrent Sheet writes via ScriptLock to prevent duplicate/race bypasses
  var scriptLock = LockService.getScriptLock();
  if (!scriptLock.tryLock(10000)) {
    return createJsonResponse({
      status: 'error',
      code: 'BUSY',
      message: 'Another registration is being finalized. Please retry in a few seconds.'
    });
  }

  try {
  ss = getSpreadsheet(ss);

  if (!ss) {
    return createJsonResponse({ status: "error", message: "Google Sheet not accessible." });
  }

  var meta = findRegistrationSheetAndColumnMap(ss);
  var regSheet = (meta && meta.sheet) ? meta.sheet : getOrCreateSheet(ss, CONFIG.REGISTRATIONS_SHEET);
  setupRegistrationHeaders(regSheet);

  // Only accept caller-supplied teamId when authenticated (Admin or verified Supabase JWT)
  // AND matching exact Pass ID format so attackers cannot hijack/spoof arbitrary IDs.
  var requestedTeamId = String(params.teamId || "").trim().toUpperCase();
  var teamId = ((isVerifiedAdmin || Boolean(verifiedJwtEmail)) && /^SYN26-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(requestedTeamId))
    ? requestedTeamId
    : generateUniqueTeamId(regSheet);
  var timestamp = Utilities.formatDate(new Date(), "Asia/Kolkata", "dd/MM/yyyy, hh:mm:ss a") + " IST";
  var scheduledDate = calculateScheduledEmailDate(new Date());
  var formattedScheduledTime = formatISTDateTime(scheduledDate);

  // Strict Duplicate Check: Team Name, Emails, Mobile Numbers (no hardcoded personal bypass)
  var reqTeamName = String(params.teamName || params.leaderName || "").trim();
  var rawLeaderPhone = String(params.leaderPhone || params.teamLeaderMobile || "").replace(/\D/g, "").slice(-10);

  var unlimitedRaw = getSecret('UNLIMITED_TEST_EMAILS', '');
  var unlimitedList = unlimitedRaw
    ? unlimitedRaw.split(',').map(function(x) { return x.trim().toLowerCase(); }).filter(Boolean)
    : [];
  var isUnlimitedWhitelisted = unlimitedList.indexOf(rawLeaderEmail) !== -1;

  var reqEmails = [
    rawLeaderEmail,
    String(params.member1Mail || params.member1Email || "").trim().toLowerCase(),
    String(params.member2Mail || params.member2Email || "").trim().toLowerCase(),
    String(params.member3Mail || params.member3Email || "").trim().toLowerCase()
  ].filter(function(e) { return e && e.indexOf("@") !== -1; });

  var reqPhones = [
    rawLeaderPhone,
    String(params.member1Phone || params.member1Mobile || "").replace(/\D/g, "").slice(-10),
    String(params.member2Phone || params.member2Mobile || "").replace(/\D/g, "").slice(-10),
    String(params.member3Phone || params.member3Mobile || "").replace(/\D/g, "").slice(-10)
  ].filter(function(p) { return p.length >= 10; });

  var isExternalCheck = String(params.collegeType || '').toLowerCase() !== 'internal';
  var reqTxnNorm = isExternalCheck ? normalizeUtrCode_(params.externalTxnId || params.txnId || '') : '';

  var existingData = regSheet.getDataRange().getValues();
  var headerMap = getHeaderMap(existingData[0]);

  var colTeamId = headerMap.teamId !== -1 ? headerMap.teamId : 0;
  var colTeamName = headerMap.teamName !== -1 ? headerMap.teamName : 2;
  var colLeaderEmail = headerMap.leaderEmail !== -1 ? headerMap.leaderEmail : 5;
  var colLeaderPhone = headerMap.leaderPhone !== -1 ? headerMap.leaderPhone : 6;
  var colM1Email = headerMap.m1Mail !== -1 ? headerMap.m1Mail : 8;
  var colM1Phone = headerMap.m1Phone !== -1 ? headerMap.m1Phone : 9;
  var colM2Email = headerMap.m2Mail !== -1 ? headerMap.m2Mail : 11;
  var colM2Phone = headerMap.m2Phone !== -1 ? headerMap.m2Phone : 12;
  var colM3Email = headerMap.m3Mail !== -1 ? headerMap.m3Mail : 14;
  var colM3Phone = headerMap.m3Phone !== -1 ? headerMap.m3Phone : 15;
  var colTxn = headerMap.transactionId !== -1 ? headerMap.transactionId : 18;

  for (var i = 1; i < existingData.length; i++) {
    var row = existingData[i];
    var existRowTeamId = String(row[colTeamId] || "").trim().toUpperCase();
    var existTeamName = String(row[colTeamName] || "").trim();

    // 0. Exact Team ID collision check (idempotent mirror protection)
    if (existRowTeamId && existRowTeamId === teamId.toUpperCase()) {
      if (!isUnlimitedWhitelisted) {
        return createJsonResponse({
          status: "duplicate",
          field: "teamId",
          message: "Pass ID '" + teamId + "' is already recorded."
        });
      }
      teamId = generateUniqueTeamId(regSheet);
    }

    // 1. Team Name Duplicate Check (Strict for everyone)
    if (reqTeamName && existTeamName && existTeamName.toLowerCase() === reqTeamName.toLowerCase()) {
      return createJsonResponse({
        status: "duplicate",
        field: "teamName",
        message: "Team name '" + reqTeamName + "' is already registered! Please choose a unique team name."
      });
    }

    // 1b. Duplicate UTR Check for external paid teams
    if (reqTxnNorm && reqTxnNorm.length >= 6) {
      var existTxnNorm = normalizeUtrCode_(row[colTxn] || "");
      if (existTxnNorm && existTxnNorm === reqTxnNorm) {
        return createJsonResponse({
          status: "duplicate",
          field: "txnId",
          message: "DUPLICATE_UTR: This UPI Transaction / UTR ID has already been submitted by another team."
        });
      }
    }

    if (!isUnlimitedWhitelisted) {
      // 2. Email Address Duplicate Check
      var existEmails = [
        String(row[colLeaderEmail] || "").trim().toLowerCase(),
        String(row[colM1Email] || "").trim().toLowerCase(),
        String(row[colM2Email] || "").trim().toLowerCase(),
        String(row[colM3Email] || "").trim().toLowerCase()
      ].filter(function(e) { return e && e.indexOf("@") !== -1; });

      for (var eIdx = 0; eIdx < reqEmails.length; eIdx++) {
        var chkEmail = reqEmails[eIdx];
        if (chkEmail && existEmails.indexOf(chkEmail) !== -1) {
          return createJsonResponse({
            status: "duplicate",
            field: "email",
            message: "Email address '" + chkEmail + "' is already registered with another team!"
          });
        }
      }

      // 3. Mobile Number Duplicate Check
      var existPhones = [
        String(row[colLeaderPhone] || "").replace(/\D/g, "").slice(-10),
        String(row[colM1Phone] || "").replace(/\D/g, "").slice(-10),
        String(row[colM2Phone] || "").replace(/\D/g, "").slice(-10),
        String(row[colM3Phone] || "").replace(/\D/g, "").slice(-10)
      ].filter(function(p) { return p.length >= 10; });

      for (var pIdx = 0; pIdx < reqPhones.length; pIdx++) {
        var chkPhone = reqPhones[pIdx];
        if (existPhones.indexOf(chkPhone) !== -1) {
          return createJsonResponse({
            status: "duplicate",
            field: "phone",
            message: "Mobile number '" + chkPhone + "' is already registered with another team!"
          });
        }
      }
    }
  }

  if (isUnlimitedWhitelisted) {
    // If teamId already exists in sheet, generate a fresh unique one so each registration creates its own distinct row and entry pass
    var idExists = false;
    for (var k = 1; k < existingData.length; k++) {
      var existId = String(existingData[k][0] || existingData[k][1] || "").trim().toUpperCase();
      if (existId === teamId.toUpperCase()) {
        idExists = true;
        break;
      }
    }
    if (idExists) {
      teamId = generateUniqueTeamId(regSheet);
    }
  }

  var combinedAttachment = receiptDriveUrl || (idCardDriveUrl ? idCardDriveUrl : "None");
  if (receiptDriveUrl && idCardDriveUrl) {
    combinedAttachment = receiptDriveUrl + "\n(ID: " + idCardDriveUrl + ")";
  }

  // Read current sheet headers for exact column placement (ensure Col Z "Entry Ref" exists)
  var headers = regSheet.getRange(1, 1, 1, Math.max(26, regSheet.getLastColumn())).getValues()[0];
  var headerMap = getHeaderMap(headers);
  if (headerMap.accessCode === -1 && !headers[25]) {
    regSheet.getRange(1, 26).setValue("Entry Ref").setFontWeight("bold");
    headers[25] = "Entry Ref";
    headerMap.accessCode = 25;
  }
  var numCols = Math.max(26, headers.length);
  var rowData = new Array(numCols).fill("");

  var refCodeVal = String(params.teamPassword || params.refCode || params.accessCode || "").trim().toUpperCase();
  if (!refCodeVal) {
    refCodeVal = generateEntryRefCode();
  }

  var teamNameVal = params.teamName || params.leaderName || "CRISPR Team";
  var collegeVal = params.college || (params.collegeType === "internal" ? "SIMATS Engineering" : "Engineering College");
  var leaderNameVal = params.teamLeaderName || params.leaderName || "";
  var leaderEmailVal = params.teamLeaderMail || params.leaderEmail || "";
  var leaderPhoneVal = params.teamLeaderMobile || params.leaderPhone || "";
  var memberCountVal = params.memberCount || "2";
  var isInternalSimats = (params.collegeType === "internal" || (collegeVal && collegeVal.toLowerCase().indexOf("simats") !== -1));
  var totalFeeVal = params.totalFee !== undefined && params.totalFee !== "" ? String(params.totalFee) : (isInternalSimats ? "0" : "400");
  var txnVal = params.externalTxnId || params.txnId || (isInternalSimats ? ("SIMATS-" + (params.internalRegNo || "INTERNAL")) : "");

  function setCol(idx, fallbackIdx, val) {
    var target = (idx !== undefined && idx !== -1) ? idx : fallbackIdx;
    if (target >= 0 && target < rowData.length) {
      rowData[target] = sanitizeSheetCell(val);
    }
  }

  setCol(headerMap.teamId, 0, teamId);
  setCol(headerMap.timestamp, 1, timestamp);
  setCol(headerMap.teamName, 2, teamNameVal);
  setCol(headerMap.college, 3, collegeVal);
  setCol(headerMap.leaderName, 4, leaderNameVal);
  setCol(headerMap.leaderEmail, 5, leaderEmailVal);
  setCol(headerMap.leaderPhone, 6, leaderPhoneVal);
  setCol(headerMap.m1Name, 7, params.member1Name || "");
  setCol(headerMap.m1Mail, 8, params.member1Mail || "");
  setCol(headerMap.m1Phone, 9, params.member1Phone || "");
  setCol(headerMap.m2Name, 10, params.member2Name || "");
  setCol(headerMap.m2Mail, 11, params.member2Mail || "");
  setCol(headerMap.m2Phone, 12, params.member2Phone || "");
  setCol(headerMap.m3Name, 13, params.member3Name || "");
  setCol(headerMap.m3Mail, 14, params.member3Mail || "");
  setCol(headerMap.m3Phone, 15, params.member3Phone || "");
  setCol(headerMap.regType, 16, isInternalSimats ? "INTERNAL" : "EXTERNAL");
  setCol(headerMap.totalFee, 17, totalFeeVal);
  setCol(headerMap.transactionId, 18, txnVal);
  setCol(headerMap.attachmentLink, 19, combinedAttachment);
  setCol(headerMap.scheduledEmailTime, 20, formattedScheduledTime); // Col U: Scheduled timestamp
  setCol(headerMap.confirmationEmailStatus, 21, "Pending");          // Col V: Pending
  setCol(headerMap.status, 22, "Registered");                        // Col W: Registered
  setCol(headerMap.checkInTime, 23, "");                             // Col X: Check-in Time
  setCol(headerMap.emailSentTime, 24, "");                           // Col Y: Email Sent Time
  setCol(headerMap.accessCode, 25, refCodeVal);                      // Col Z: Entry Ref (sent quietly inside confirmation mail)

  regSheet.appendRow(rowData);
  Logger.log("✅ Registered Team in Sheet: " + teamId + " (Scheduled for " + formattedScheduledTime + ")");

  return createJsonResponse({
    status: "success",
    teamId: teamId,
    teamPassword: refCodeVal,
    scheduledEmailTime: formattedScheduledTime,
    message: "Registration successful! Record created in Google Sheets. Confirmation pass scheduled for dispatch."
  });
  } finally {
    try { scriptLock.releaseLock(); } catch (unlockErr) {}
  }
}

// ─── GET REQUEST ROUTER (REST & JSONP) ───────────────────────────────
function doGet(e) {
  try {
    var params = (e && e.parameter) ? e.parameter : {};
    var action = (params.action || "").toLowerCase().trim();
    var query = (params.id || params.teamId || params.email || params.phone || "").trim();
    var callback = params.callback;
    var ss = getSpreadsheet();
    var STAFF_ROLES = ["superadmin", "admin", "coordinator", "reception", "verifier", "judge"];
    var CHECKIN_ROLES = ["superadmin", "admin", "coordinator", "reception"];
    var ADMIN_ROLES = ["superadmin", "admin"];
    var EVAL_READ_ROLES = ["superadmin", "admin", "coordinator", "verifier", "judge"];
    var EVAL_WRITE_ROLES = ["superadmin", "admin", "judge"];

    // 1. ACTION: PASS LOOKUP (Data-minimized unless verified staff)
    if (action === "getticket" || action === "getpass" || action === "ticket") {
      var ticket = findTicketByIdOrEmail(ss, query, params.email);
      if (ticket) {
        var staffAuth = requireAuthorizedRequest(STAFF_ROLES, params, e, null);
        return createJsonResponse({
          status: "success",
          data: staffAuth.ok ? ticket : minimizeTicketForPublic(ticket)
        }, callback);
      } else {
        return createJsonResponse({ status: "not_found", message: "Pass not found." }, callback);
      }
    }

    // 2. ACTION: 4-STAGE DYNAMIC HTML PASS RENDERER (Masked public view; never fakes verified status)
    if (action === "pass" || action === "verify" || (!action && query && !callback)) {
      var matchedData = findTicketByIdOrEmail(ss, query, params.email);
      matchedData = matchedData ? minimizeTicketForPublic(matchedData) : {
        teamId: query || "INVALID",
        teamName: "Pass Not Found",
        college: "—",
        leaderName: "—",
        leaderEmail: "",
        leaderPhone: "",
        members: [],
        memberDetails: [],
        status: "Not Found",
        notFound: true
      };
      return HtmlService.createHtmlOutput(renderStateMachinePassHtml(matchedData))
        .setTitle("CRISPR '26 · Entry Pass - " + String(matchedData.teamName || "Pass").replace(/[<>]/g, "") + " [" + String(matchedData.teamId || "ID").replace(/[<>]/g, "") + "]")
        .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL)
        .addMetaTag('viewport', 'width=device-width, initial-scale=1.0');
    }

    // 3. ACTION: GET ALL REGISTERED TEAMS (Protected: Organizer/Staff)
    if (action === "getallteams" || action === "getteams" || action === "getall" || action === "sync" || action === "all") {
      var teamAuth = requireAuthorizedRequest(STAFF_ROLES, params, e, null);
      if (!teamAuth.ok) return createJsonResponse({ status: "unauthorized", message: teamAuth.error }, callback);
      var allTeams = getAllTeamsCached_(ss);
      return createJsonResponse({ status: "success", data: allTeams, total: allTeams.length }, callback);
    }

    // 4. ACTION: CHECK-IN (Protected: Reception / Coordinator / Admin)
    if (action === "checkin" || action === "markattendance") {
      var checkinAuth = requireAuthorizedRequest(CHECKIN_ROLES, params, e, null);
      if (!checkinAuth.ok) return createJsonResponse({ status: "unauthorized", message: checkinAuth.error }, callback);
      return handleCheckIn(ss, Object.assign({}, params, { verifiedBy: checkinAuth.session.name || params.verifiedBy }), callback);
    }

    // 5. ACTION: UNCHECK / UNDO ATTENDANCE (Protected: Admin only)
    if (action === "uncheck" || action === "unmarkattendance") {
      var uncheckAuth = requireAuthorizedRequest(ADMIN_ROLES, params, e, null);
      if (!uncheckAuth.ok) return createJsonResponse({ status: "unauthorized", message: uncheckAuth.error }, callback);
      return handleUncheck(ss, params);
    }

    // 6. ACTION: GET ALL PRESENT TEAMS (Protected: Staff)
    if (action === "getattendance" || action === "getpresentteams") {
      var attAuth = requireAuthorizedRequest(STAFF_ROLES, params, e, null);
      if (!attAuth.ok) return createJsonResponse({ status: "unauthorized", message: attAuth.error }, callback);
      try {
        var cachedAtt = CacheService.getScriptCache().get("cache_attendance_v2");
        if (cachedAtt && params.forceRefresh !== "true") {
          return createJsonResponse(JSON.parse(cachedAtt), callback);
        }
      } catch (e) {}

      var attendanceData = getAttendanceList(ss);
      var attResp = { status: "success", data: attendanceData };
      try { CacheService.getScriptCache().put("cache_attendance_v2", JSON.stringify(attResp), 30); } catch (e) {}
      return createJsonResponse(attResp, callback);
    }

    // 7. ACTION: DESK STATS (Aggregate counts only; protected for Staff)
    if (action === "getstats") {
      var statsAuth = requireAuthorizedRequest(STAFF_ROLES, params, e, null);
      if (!statsAuth.ok) return createJsonResponse({ status: "unauthorized", message: statsAuth.error }, callback);
      try {
        var cachedStats = CacheService.getScriptCache().get("cache_stats_v2");
        if (cachedStats && params.forceRefresh !== "true") {
          return createJsonResponse(JSON.parse(cachedStats), callback);
        }
      } catch (e) {}

      var meta = findRegistrationSheetAndColumnMap(ss);
      var attSheet = getOrCreateSheet(ss, CONFIG.ATTENDANCE_SHEET);
      var totalReg = (meta && meta.sheet) ? Math.max(0, meta.sheet.getLastRow() - 1) : 0;
      var totalCheckedIn = attSheet ? Math.max(0, attSheet.getLastRow() - 1) : 0;
      var statsData = {
        status: "success",
        totalRegistered: totalReg,
        totalCheckedIn: totalCheckedIn,
        totalPending: Math.max(0, totalReg - totalCheckedIn)
      };
      try { CacheService.getScriptCache().put("cache_stats_v2", JSON.stringify(statsData), 30); } catch (e) {}
      return createJsonResponse(statsData, callback);
    }

    // 8. ACTION: PROCESS SCHEDULED EMAILS (Protected: Admin only)
    if (action === "processemails" || action === "sendpendingemails" || action === "triggeremails") {
      var mailQueueAuth = requireAuthorizedRequest(ADMIN_ROLES, params, e, null);
      if (!mailQueueAuth.ok) return createJsonResponse({ status: "unauthorized", message: mailQueueAuth.error }, callback);
      var processed = processPendingRegistrationEmails();
      return createJsonResponse({
        status: "success",
        message: "Email dispatch queue executed.",
        processedCount: processed
      }, callback);
    }

    // 9. ACTION: SEND / VERIFY ORGANIZER LOGIN OTP (Server-side CSPRNG & hashed)
    if (action === "sendadminotp" || action === "sendotp" || action === "adminotp") {
      return handleSendAdminOtp(ss, params, callback);
    }
    if (action === "verifyadminotp" || action === "verifyotp") {
      return handleVerifyAdminOtp(ss, params, callback);
    }

    // 10. ACTION: AUTO-REPAIR SHEET COLUMNS (Protected: Admin only)
    if (action === "repairsheet" || action === "repair" || action === "fixcolumns") {
      var repairAuth = requireAuthorizedRequest(ADMIN_ROLES, params, e, null);
      if (!repairAuth.ok) return createJsonResponse({ status: "unauthorized", message: repairAuth.error }, callback);
      var fixedCount = repairSheetColumnsAndTimestamps();
      return createJsonResponse({ status: "success", message: "Repaired " + fixedCount + " row(s) in Sheet1.", repaired: fixedCount }, callback);
    }

    // 11. ACTION: JURY EVALUATIONS (Strictly Authenticated & Role-Scoped)
    if (action === "submitevaluation" || action === "submiteval" || action === "score") {
      var evalWriteAuth = requireAuthorizedRequest(EVAL_WRITE_ROLES, params, e, null);
      if (!evalWriteAuth.ok) return createJsonResponse({ status: "unauthorized", message: evalWriteAuth.error }, callback);
      return handleSubmitEvaluation(ss, params, callback, evalWriteAuth.session);
    }

    if (action === "getevaluations" || action === "getevals" || action === "scores") {
      var evalReadAuth = requireAuthorizedRequest(EVAL_READ_ROLES, params, e, null);
      if (!evalReadAuth.ok) return createJsonResponse({ status: "unauthorized", message: evalReadAuth.error }, callback);
      return handleGetEvaluations(ss, params, callback, evalReadAuth.session);
    }

    if (action === "recalculaterounds" || action === "recalculatesummary" || action === "recalc") {
      var recalcAuth = requireAuthorizedRequest(ADMIN_ROLES, params, e, null);
      if (!recalcAuth.ok) return createJsonResponse({ status: "unauthorized", message: recalcAuth.error }, callback);
      return createJsonResponse(recalculateAllRoundsAndSummary(ss), callback);
    }

    // 12. ACTION: ADMIN LOGIN & EVALUATOR DATABASE MANAGEMENT
    if (action === "adminlogin" || action === "evaluatoradminlogin") {
      return handleAdminLogin(ss, params, callback);
    }

    if (action === "getevaluators" || action === "evaluators" || action === "judges") {
      var listEvalAuth = requireAuthorizedRequest(ADMIN_ROLES, params, e, null);
      if (!listEvalAuth.ok) return createJsonResponse({ status: "unauthorized", message: listEvalAuth.error }, callback);
      return handleGetEvaluators(ss, params, callback);
    }

    if (action === "addevaluator" || action === "createevaluator" || action === "saveevaluator") {
      var addEvalAuth = requireAuthorizedRequest(ADMIN_ROLES, params, e, null);
      if (!addEvalAuth.ok) return createJsonResponse({ status: "unauthorized", message: addEvalAuth.error }, callback);
      return handleAddEvaluator(ss, params, callback);
    }

    if (action === "deleteevaluator" || action === "removeevaluator") {
      var delEvalAuth = requireAuthorizedRequest(ADMIN_ROLES, params, e, null);
      if (!delEvalAuth.ok) return createJsonResponse({ status: "unauthorized", message: delEvalAuth.error }, callback);
      return handleDeleteEvaluator(ss, params, callback);
    }

    if (action === "verifyevaluatorlogin" || action === "verifylogin" || action === "judgelogin") {
      return handleVerifyEvaluatorLogin(ss, params, callback);
    }

    Logger.log("ℹ️ doGet executed with health check status.");
    return createJsonResponse({
      status: "active",
      message: "CRISPR '26 / SYNORA '26 Google Apps Script Engine is Live!"
    }, callback);

  } catch (error) {
    Logger.log("❌ doGet error: " + error.toString());
    return createJsonResponse({
      status: "error",
      message: "Internal server error."
    }, e && e.parameter ? e.parameter.callback : null);
  }
}

// ─── POST REQUEST ROUTER ─────────────────────────────────────────────
function doPost(e) {
  try {
    var params = (e && e.parameter) ? e.parameter : {};
    var rawContent = (e && e.postData && e.postData.contents) ? e.postData.contents : "";
    var postJson = null;

    if (rawContent && rawContent.trim().charAt(0) === '{') {
      try {
        postJson = JSON.parse(rawContent);
      } catch (jsonErr) {}
    }

    var mergedParams = Object.assign({}, params, postJson || {});
    var action = (mergedParams.action || "").toLowerCase().trim();
    var ss = getSpreadsheet();
    var STAFF_ROLES = ["superadmin", "admin", "coordinator", "reception", "verifier", "judge"];
    var CHECKIN_ROLES = ["superadmin", "admin", "coordinator", "reception"];
    var ADMIN_ROLES = ["superadmin", "admin"];
    var EVAL_READ_ROLES = ["superadmin", "admin", "coordinator", "verifier", "judge"];
    var EVAL_WRITE_ROLES = ["superadmin", "admin", "judge"];

    // 1. PROTECTED READS
    if (action === "getallteams" || action === "getteams" || action === "getall" || action === "sync" || action === "all") {
      var teamAuth = requireAuthorizedRequest(STAFF_ROLES, mergedParams, e, postJson);
      if (!teamAuth.ok) return createJsonResponse({ status: "unauthorized", message: teamAuth.error });
      var allTeams = getAllTeamsCached_(ss);
      return createJsonResponse({ status: "success", data: allTeams, total: allTeams.length });
    }

    if (action === "getattendance" || action === "getpresentteams") {
      var attAuth = requireAuthorizedRequest(STAFF_ROLES, mergedParams, e, postJson);
      if (!attAuth.ok) return createJsonResponse({ status: "unauthorized", message: attAuth.error });
      var attendanceData = getAttendanceList(ss);
      return createJsonResponse({ status: "success", data: attendanceData });
    }

    if (action === "getstats") {
      var statsAuth = requireAuthorizedRequest(STAFF_ROLES, mergedParams, e, postJson);
      if (!statsAuth.ok) return createJsonResponse({ status: "unauthorized", message: statsAuth.error });
      var meta = findRegistrationSheetAndColumnMap(ss);
      var attSheet = getOrCreateSheet(ss, CONFIG.ATTENDANCE_SHEET);
      var totalTeams = 0, presentTeams = 0;
      if (meta && meta.sheet) totalTeams = Math.max(0, meta.sheet.getLastRow() - 1);
      if (attSheet) presentTeams = Math.max(0, attSheet.getLastRow() - 1);

      return createJsonResponse({
        status: "success",
        data: {
          totalRegistered: totalTeams,
          presentTeams: presentTeams,
          awaitingArrival: Math.max(0, totalTeams - presentTeams),
          certificateEligible: presentTeams
        }
      });
    }

    // 2. ATTENDANCE CHECK-IN / UNCHECK
    if (action === "batchcheckin") {
      var batchAuth = requireAuthorizedRequest(CHECKIN_ROLES, mergedParams, e, postJson);
      if (!batchAuth.ok) return createJsonResponse({ status: "unauthorized", message: batchAuth.error });
      return handleBatchCheckIn(ss, mergedParams);
    }

    if (action === "checkin" || action === "markattendance") {
      var checkinAuth = requireAuthorizedRequest(CHECKIN_ROLES, mergedParams, e, postJson);
      if (!checkinAuth.ok) return createJsonResponse({ status: "unauthorized", message: checkinAuth.error });
      return handleCheckIn(ss, Object.assign({}, mergedParams, { verifiedBy: checkinAuth.session.name || mergedParams.verifiedBy }));
    }

    if (action === "uncheck" || action === "unmarkattendance") {
      var uncheckAuth = requireAuthorizedRequest(ADMIN_ROLES, mergedParams, e, postJson);
      if (!uncheckAuth.ok) return createJsonResponse({ status: "unauthorized", message: uncheckAuth.error });
      return handleUncheck(ss, mergedParams);
    }

    if (action === "deleteteam" || action === "deleteregistration") {
      var delTeamAuth = requireAuthorizedRequest(ADMIN_ROLES, mergedParams, e, postJson);
      if (!delTeamAuth.ok) return createJsonResponse({ status: "unauthorized", message: delTeamAuth.error });
      return handleDeleteTeam(ss, mergedParams);
    }

    if (action === "resendconfirmation" || action === "resendemail") {
      var resendAuth = requireAuthorizedRequest(ADMIN_ROLES, mergedParams, e, postJson);
      if (!resendAuth.ok) return createJsonResponse({ status: "unauthorized", message: resendAuth.error });
      return handleResendConfirmation(ss, mergedParams);
    }

    // 3. ACTION: SEND PARTICIPATION CERTIFICATES (Protected: Admin / Verifier)
    if (action === "sendemail") {
      var mailAuth = requireAuthorizedRequest(["superadmin", "admin", "verifier"], mergedParams, e, postJson);
      if (!mailAuth.ok && !validateAdminAuth(e, postJson)) {
        return createJsonResponse({ status: "unauthorized", message: "Unauthorized: valid organizer token required." });
      }

      var email = String(mergedParams.email || "").trim().toLowerCase();
      var leaderName = String(mergedParams.leaderName || "Delegate").trim();
      var teamName = String(mergedParams.teamName || "CRISPR Team").trim();
      var attachmentsData = Array.isArray(mergedParams.attachments) ? mergedParams.attachments : [];

      if (!email || email.indexOf("@") === -1) {
        return createJsonResponse({ status: "error", message: "Valid recipient email is required." });
      }
      if (attachmentsData.length > 10) {
        return createJsonResponse({ status: "error", message: "Maximum 10 attachments allowed per dispatch." });
      }

      var allowedMimes = { "application/pdf": true, "image/png": true, "image/jpeg": true };
      var emailAttachments = [];
      for (var i = 0; i < attachmentsData.length; i++) {
        var fileData = attachmentsData[i];
        var mime = String(fileData.mimeType || "application/pdf").toLowerCase().trim();
        if (!allowedMimes[mime]) {
          return createJsonResponse({ status: "error", message: "Unsupported attachment MIME type." });
        }
        var rawB64 = String(fileData.base64Data || "");
        if (rawB64.indexOf(",") !== -1) rawB64 = rawB64.split(",")[1];
        rawB64 = rawB64.replace(/\s+/g, '');

        if (rawB64.length > 0) {
          var decoded = Utilities.base64Decode(rawB64);
          if (decoded.length > 5 * 1024 * 1024) {
            return createJsonResponse({ status: "error", message: "Attachment exceeds 5 MB limit." });
          }
          var fileName = String(fileData.name || ('Certificate_' + (i + 1) + '.pdf')).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80);
          var blob = Utilities.newBlob(decoded, mime, fileName);
          emailAttachments.push(blob);
        }
      }

      var emailSent = false;
      if (emailAttachments.length > 0) {
        var subject = "CRISPR '26 Participation Certificates - Team " + teamName;
        var body = "Dear " + leaderName + ",\n\n" +
                   "Attached are the official participation certificates for CRISPR '26 conducted by SIMATS Engineering.\n\n" +
                   "Best regards,\nDepartment of Medical Biotechnology,\nSIMATS Engineering, Chennai.";

        try {
          MailApp.sendEmail({
            to: email,
            subject: subject,
            body: body,
            attachments: emailAttachments
          });
          emailSent = true;
        } catch (mailErr) {
          Logger.log("❌ sendemail failed: " + mailErr.toString());
          return createJsonResponse({ status: "error", message: "Failed to dispatch certificate email." });
        }
      }

      return createJsonResponse({
        status: emailSent ? "success" : "error",
        message: emailSent ? "Certificates delivered successfully." : "No certificate attachments provided."
      });
    }

    // 4. ACTION: SEND / VERIFY ORGANIZER LOGIN OTP (Email OTP handled by Apps Script)
    if (action === "sendadminotp" || action === "sendotp" || action === "adminotp") {
      return handleSendAdminOtp(ss, mergedParams);
    }
    if (action === "verifyadminotp" || action === "verifyotp") {
      return handleVerifyAdminOtp(ss, mergedParams);
    }
    // Server-to-server session verification for Supabase Edge Function `organizer-otp-exchange`
    // (POST only so session tokens never appear in URLs or access logs)
    if (action === "verifyadminsession") {
      var otpSess = getAuthenticatedSession(mergedParams);
      if (!otpSess || !otpSess.email || STAFF_ROLES.indexOf(String(otpSess.role || "").toLowerCase()) === -1) {
        return createJsonResponse({
          status: "unauthorized",
          message: "Invalid or expired organizer OTP session."
        });
      }
      return createJsonResponse({
        status: "success",
        session: {
          email: String(otpSess.email).trim().toLowerCase(),
          role: String(otpSess.role).trim().toLowerCase(),
          name: String(otpSess.name || "Authorized Organizer").trim(),
          expiresAt: otpSess.expiresAt
        }
      });
    }

    // 5. ACTION: AUTO-REPAIR SHEET COLUMNS (Protected: Admin only)
    if (action === "repairsheet" || action === "repair" || action === "fixcolumns") {
      var repairAuth = requireAuthorizedRequest(ADMIN_ROLES, mergedParams, e, postJson);
      if (!repairAuth.ok) return createJsonResponse({ status: "unauthorized", message: repairAuth.error });
      var fixedCount = repairSheetColumnsAndTimestamps();
      return createJsonResponse({ status: "success", message: "Repaired " + fixedCount + " row(s) in Sheet1.", repaired: fixedCount });
    }

    // 6. ACTION: JURY EVALUATIONS (Strictly Authenticated & Role-Scoped)
    if (action === "submitevaluation" || action === "submiteval" || action === "score") {
      var evalWriteAuth = requireAuthorizedRequest(EVAL_WRITE_ROLES, mergedParams, e, postJson);
      if (!evalWriteAuth.ok) return createJsonResponse({ status: "unauthorized", message: evalWriteAuth.error });
      return handleSubmitEvaluation(ss, mergedParams, null, evalWriteAuth.session);
    }

    if (action === "getevaluations" || action === "getevals" || action === "scores") {
      var evalReadAuth = requireAuthorizedRequest(EVAL_READ_ROLES, mergedParams, e, postJson);
      if (!evalReadAuth.ok) return createJsonResponse({ status: "unauthorized", message: evalReadAuth.error });
      return handleGetEvaluations(ss, mergedParams, null, evalReadAuth.session);
    }

    if (action === "recalculaterounds" || action === "recalculatesummary" || action === "recalc") {
      var recalcAuth = requireAuthorizedRequest(ADMIN_ROLES, mergedParams, e, postJson);
      if (!recalcAuth.ok) return createJsonResponse({ status: "unauthorized", message: recalcAuth.error });
      return createJsonResponse(recalculateAllRoundsAndSummary(ss));
    }

    // 7. ACTION: ADMIN LOGIN & EVALUATOR DATABASE MANAGEMENT
    if (action === "adminlogin" || action === "evaluatoradminlogin") {
      return handleAdminLogin(ss, mergedParams);
    }

    if (action === "getevaluators" || action === "evaluators" || action === "judges") {
      var listEvalAuth = requireAuthorizedRequest(ADMIN_ROLES, mergedParams, e, postJson);
      if (!listEvalAuth.ok) return createJsonResponse({ status: "unauthorized", message: listEvalAuth.error });
      return handleGetEvaluators(ss, mergedParams);
    }

    if (action === "addevaluator" || action === "createevaluator" || action === "saveevaluator") {
      var addEvalAuth = requireAuthorizedRequest(ADMIN_ROLES, mergedParams, e, postJson);
      if (!addEvalAuth.ok) return createJsonResponse({ status: "unauthorized", message: addEvalAuth.error });
      return handleAddEvaluator(ss, mergedParams);
    }

    if (action === "deleteevaluator" || action === "removeevaluator") {
      var delEvalAuth = requireAuthorizedRequest(ADMIN_ROLES, mergedParams, e, postJson);
      if (!delEvalAuth.ok) return createJsonResponse({ status: "unauthorized", message: delEvalAuth.error });
      return handleDeleteEvaluator(ss, mergedParams);
    }

    if (action === "verifyevaluatorlogin" || action === "verifylogin" || action === "judgelogin") {
      return handleVerifyEvaluatorLogin(ss, mergedParams);
    }

    // 8. ACTION: NEW REGISTRATION (Public)
    if (!mergedParams.teamName && !mergedParams.leaderName && !mergedParams.teamLeaderName && !mergedParams.leaderEmail && !mergedParams.action) {
      Logger.log("ℹ️ doPost received empty payload.");
      return createJsonResponse({
        status: "ready",
        message: "CRISPR '26 POST endpoint is active."
      });
    }

    if (action && action !== "register") {
      return createJsonResponse({ status: "error", code: "UNKNOWN_ACTION", message: "Unknown action." });
    }

    return handleRegistration(ss, mergedParams, e, postJson);

  } catch (error) {
    Logger.log("❌ doPost error: " + error.toString());
    return createJsonResponse({
      status: "error",
      message: "Internal server error."
    });
  }
}

// ─── ADMIN: RESEND EXACT REGISTRATION CONFIRMATION EMAIL ───────────────
function handleResendConfirmation(ss, params) {
  var resendLock = LockService.getScriptLock();
  if (!resendLock.tryLock(8000)) {
    return createJsonResponse({ status: "busy", message: "Mailer is busy handling another request. Please retry in a few seconds." });
  }
  try {
    params = params || {};
    var targetId = String(params.teamId || params.id || "").trim().toUpperCase();
    if (!targetId) {
      return createJsonResponse({ status: "error", message: "Team ID is required." });
    }

    var cache = CacheService.getScriptCache();
    var coolKey = "resend_cd_" + targetId;
    if (cache.get(coolKey)) {
      return createJsonResponse({
        status: "error",
        message: "Confirmation email was just resent for " + targetId + ". Wait 30 seconds before resending again."
      });
    }

    ss = getSpreadsheet(ss);
    var meta = ss ? findRegistrationSheetAndColumnMap(ss) : null;
    var sheet = (meta && meta.sheet) ? meta.sheet : (ss ? ss.getSheetByName(CONFIG.REGISTRATIONS_SHEET) : null);
    var details = null;
    var matchedRowIdx = -1;
    var colSentTime = 24;
    var colEmailStatus = 21;

    if (sheet && sheet.getLastRow() > 1) {
      var data = sheet.getDataRange().getValues();
      var headerMap = getHeaderMap(data[0]);
      colSentTime = headerMap.emailSentTime !== -1 ? headerMap.emailSentTime : 24;
      colEmailStatus = headerMap.confirmationEmailStatus !== -1 ? headerMap.confirmationEmailStatus : 21;
      var colId = headerMap.teamId !== -1 ? headerMap.teamId : 0;

      for (var i = 1; i < data.length; i++) {
        var row = data[i];
        var rowId = String(row[colId] || "").trim().toUpperCase();
        if (rowId === targetId) {
          var membersList = [];
          if (headerMap.m1Name !== -1 && row[headerMap.m1Name]) membersList.push(String(row[headerMap.m1Name]).trim());
          if (headerMap.m2Name !== -1 && row[headerMap.m2Name]) membersList.push(String(row[headerMap.m2Name]).trim());
          if (headerMap.m3Name !== -1 && row[headerMap.m3Name]) membersList.push(String(row[headerMap.m3Name]).trim());
          var membersStr = membersList.length > 0
            ? membersList.join(", ")
            : (headerMap.members !== -1 && row[headerMap.members] ? String(row[headerMap.members]).trim() : "");
          var regType = (headerMap.regType !== -1 && row[headerMap.regType]) ? String(row[headerMap.regType]).trim() : "INTERNAL";
          var college = regType.toUpperCase() === "INTERNAL"
            ? "SIMATS Engineering"
            : (headerMap.college !== -1 && row[headerMap.college] ? String(row[headerMap.college]).trim() : "External College");
          var rowRefCode = (headerMap.accessCode !== -1 && row[headerMap.accessCode])
            ? String(row[headerMap.accessCode]).trim().toUpperCase()
            : "";

          details = {
            teamId: targetId,
            teamName: (headerMap.teamName !== -1 && row[headerMap.teamName]) ? String(row[headerMap.teamName]).trim() : "CRISPR Team",
            college: college,
            leaderName: (headerMap.leaderName !== -1 && row[headerMap.leaderName]) ? String(row[headerMap.leaderName]).trim() : "Team Leader",
            leaderEmail: (headerMap.leaderEmail !== -1 && row[headerMap.leaderEmail]) ? String(row[headerMap.leaderEmail]).trim().toLowerCase() : "",
            leaderPhone: (headerMap.leaderPhone !== -1 && row[headerMap.leaderPhone]) ? String(row[headerMap.leaderPhone]).trim() : "",
            membersStr: membersStr,
            refCode: rowRefCode
          };
          matchedRowIdx = i;
          break;
        }
      }
    }

    // Fallback: allow Supabase-verified metadata from admin-comms when Sheet mirror hasn't caught up yet
    if ((!details || !details.leaderEmail) && params.leaderEmail && String(params.leaderEmail).indexOf("@") !== -1) {
      details = {
        teamId: targetId,
        teamName: String(params.teamName || "CRISPR Team").trim(),
        college: String(params.college || "SIMATS Engineering").trim(),
        leaderName: String(params.leaderName || "Team Leader").trim(),
        leaderEmail: String(params.leaderEmail).trim().toLowerCase(),
        leaderPhone: String(params.leaderPhone || "").trim(),
        membersStr: String(params.members || "").trim(),
        refCode: ""
      };
    }

    if (!details || !details.leaderEmail || details.leaderEmail.indexOf("@") === -1) {
      return createJsonResponse({ status: "error", message: "Team " + targetId + " was not found with a valid email." });
    }

    var sent = sendRegistrationConfirmationEmail(details);
    if (!sent) {
      return createJsonResponse({ status: "error", message: "MailApp/GmailApp could not send the confirmation email. Check Apps Script quota & logs." });
    }

    cache.put(coolKey, "1", 30);
    if (sheet && matchedRowIdx >= 1) {
      try {
        sheet.getRange(matchedRowIdx + 1, colEmailStatus + 1).setValue("Sent");
        sheet.getRange(matchedRowIdx + 1, colSentTime + 1).setValue(formatISTDateTime(new Date()));
      } catch (stampErr) {}
    }

    return createJsonResponse({
      status: "success",
      teamId: targetId,
      sentTo: details.leaderEmail,
      message: "Exact official confirmation email resent to " + details.leaderEmail + " (" + targetId + ")."
    });
  } catch (err) {
    Logger.log("❌ handleResendConfirmation error: " + err.toString());
    return createJsonResponse({ status: "error", message: "Could not resend confirmation email." });
  } finally {
    try { resendLock.releaseLock(); } catch (e) {}
  }
}

// ─── JSON & SAFE JSONP RESPONSE BUILDER ──────────────────────────────
function createJsonResponse(data, callback) {
  if (!data) data = { status: "success", message: "Response OK" };
  var outputText = JSON.stringify(data);
  if (callback) {
    var cleanCb = String(callback).trim();
    // Strictly validate JSONP callback identifier to prevent reflected JS injection (SEC-017)
    if (!/^[a-zA-Z_$][a-zA-Z0-9_$.]{0,60}$/.test(cleanCb)) {
      return ContentService.createTextOutput(JSON.stringify({ status: "error", message: "Invalid JSONP callback identifier." }))
        .setMimeType(ContentService.MimeType.JSON);
    }
    outputText = cleanCb + "(" + outputText + ");";
    return ContentService.createTextOutput(outputText).setMimeType(ContentService.MimeType.JAVASCRIPT);
  }
  return ContentService.createTextOutput(outputText).setMimeType(ContentService.MimeType.JSON);
}
