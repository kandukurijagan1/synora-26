/**
 * Standalone College Mailer for CRISPR '26 / SYNORA '26 Certificates
 * -------------------------------------------------------------------
 * Deploy THIS script under your COLLEGE Google Workspace account
 * (up to 1,500 emails/day via MailApp) — separate from your main Sheet script.
 *
 * Setup (one-time, takes 2 minutes):
 *   1. Open https://script.google.com while signed in with your COLLEGE email.
 *   2. Click "New project", paste this entire file, and save.
 *   3. Go to Project Settings (gear icon) -> Script Properties -> Add property:
 *        Property: MAILER_SECRET
 *        Value:    (generate a long random string, e.g. 32+ chars)
 *   4. Click Deploy -> New deployment -> Select type: Web app
 *        Execute as:      Me (your college email)
 *        Who has access:  Anyone
 *   5. Copy the Web App URL (ends in /exec).
 *   6. In Supabase Dashboard -> Edge Functions -> Secrets, add BOTH:
 *        COLLEGE_MAILER_URL    = <your /exec Web App URL>
 *        COLLEGE_MAILER_SECRET = <exact same MAILER_SECRET>
 *
 * Security:
 *   - NEVER paste MAILER_SECRET in frontend code or GitHub.
 *   - Only the Supabase Edge Function (after verifying Admin JWT + DB eligibility)
 *     calls this Web App server-to-server.
 */

var ALLOWED_MIMES = {
  "application/zip": true,
  "application/pdf": true,
  "image/png": true,
  "image/jpeg": true,
};
var MAX_ATTACHMENTS = 5;
var MAX_SINGLE_BYTES = 10 * 1024 * 1024; // 10 MB per attachment
var MAX_TOTAL_BYTES = 15 * 1024 * 1024; // 15 MB combined
var MAX_RAW_BODY_BYTES = 22 * 1024 * 1024; // Raw JSON envelope cap

function hasExpectedMagicBytes(bytes, mime) {
  if (!bytes || bytes.length < 4) return false;
  var b0 = bytes[0] & 0xff, b1 = bytes[1] & 0xff, b2 = bytes[2] & 0xff, b3 = bytes[3] & 0xff;
  if (mime === "application/zip") return b0 === 0x50 && b1 === 0x4b;
  if (mime === "application/pdf") return bytes.length >= 5 && b0 === 0x25 && b1 === 0x50 && b2 === 0x44 && b3 === 0x46 && (bytes[4] & 0xff) === 0x2d;
  if (mime === "image/png") return b0 === 0x89 && b1 === 0x50 && b2 === 0x4e && b3 === 0x47;
  if (mime === "image/jpeg") return b0 === 0xff && b1 === 0xd8 && b2 === 0xff;
  return false;
}

function safeEqual(a, b) {
  var sa = String(a || "");
  var sb = String(b || "");
  if (sa.length === 0 || sa.length !== sb.length) return false;
  var diff = 0;
  for (var i = 0; i < sa.length; i++) {
    diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
  }
  return diff === 0;
}

function jsonOut(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function sanitizeFileName(rawName, fallbackExt) {
  var cleaned = String(rawName || ("certificates." + fallbackExt))
    .replace(/[^a-zA-Z0-9._-]/g, "_")
    .slice(0, 80);
  return cleaned || ("certificates." + fallbackExt);
}

function isZipBytes(bytes) {
  // Signed byte values in Apps Script: 'P' = 80, 'K' = 75
  return bytes && bytes.length >= 4 && bytes[0] === 80 && bytes[1] === 75;
}

function checkRemainingQuota() {
  var remaining = MailApp.getRemainingDailyQuota();
  Logger.log("Remaining daily MailApp quota: " + remaining);
  return remaining;
}

function doGet() {
  return jsonOut({
    status: "ok",
    service: "college-certificate-mailer",
    message: "Ready (POST only with valid MAILER_SECRET).",
  });
}

function doPost(e) {
  try {
    var expectedSecret = PropertiesService.getScriptProperties().getProperty("MAILER_SECRET") || "";
    if (!expectedSecret || expectedSecret.length < 16) {
      return jsonOut({
        status: "error",
        message: "MAILER_SECRET Script Property is not configured on CollegeMailer.",
      });
    }

    var rawBody = e && e.postData && e.postData.contents ? String(e.postData.contents) : "";
    if (!rawBody) {
      return jsonOut({ status: "error", message: "Empty request body." });
    }
    if (rawBody.length > MAX_RAW_BODY_BYTES) {
      return jsonOut({ status: "error", message: "Request body exceeds maximum allowed size." });
    }

    var payload = JSON.parse(rawBody);
    if (!safeEqual(payload.secret, expectedSecret)) {
      return jsonOut({ status: "unauthorized", message: "Invalid MAILER_SECRET." });
    }

    var toEmail = String(payload.to || "").replace(/[\r\n]+/g, "").trim().toLowerCase();
    if (!toEmail || toEmail.indexOf("@") === -1 || toEmail.indexOf(",") !== -1 || toEmail.indexOf(";") !== -1) {
      return jsonOut({ status: "error", message: "Valid single recipient email is required." });
    }

    // Idempotency dedup protects against duplicate certificate emails on transient retries
    var rawIdemKey = String(payload.idempotencyKey || "").replace(/[^a-zA-Z0-9._:-]/g, "").slice(0, 120);
    var scriptCache = CacheService.getScriptCache();
    var cacheKey = rawIdemKey ? ("cm_idem_" + rawIdemKey) : "";
    if (cacheKey && scriptCache.get(cacheKey)) {
      return jsonOut({
        status: "success",
        duplicateSkipped: true,
        remainingQuota: MailApp.getRemainingDailyQuota(),
        message: "Certificate email already dispatched for this request (idempotency dedup).",
      });
    }

    var subject = String(payload.subject || "Official Participation Certificates").replace(/[\r\n]+/g, " ").trim().slice(0, 180);
    var htmlBody = String(payload.html || "").trim();
    var textBody = String(
      payload.text ||
      "Dear " + String(payload.leaderName || "Team Leader") + ",\n\n" +
      "Attached is the ZIP archive containing official certificates for all members of Team " +
      String(payload.teamName || "") + ".\n\nBest regards,\nOrganizing Committee"
    );

    var rawAtts = Array.isArray(payload.attachments) ? payload.attachments : [];
    var allowNoAttachments = payload.allowNoAttachments === true;
    if (rawAtts.length > MAX_ATTACHMENTS || (rawAtts.length === 0 && !allowNoAttachments)) {
      return jsonOut({ status: "error", message: "Provide between 1 and " + MAX_ATTACHMENTS + " attachments." });
    }

    var remaining = MailApp.getRemainingDailyQuota();
    if (remaining <= 0) {
      return jsonOut({
        status: "quota_exceeded",
        remainingQuota: 0,
        message: "Daily college mail sending quota is exhausted. Try again after quota reset.",
      });
    }

    var blobs = [];
    var totalBytes = 0;
    for (var i = 0; i < rawAtts.length; i++) {
      var att = rawAtts[i] || {};
      var mime = String(att.mimeType || "").toLowerCase().trim();
      if (!ALLOWED_MIMES[mime]) {
        return jsonOut({ status: "error", message: "Unsupported attachment MIME type." });
      }
      var b64 = String(att.base64Data || "");
      if (b64.indexOf(",") !== -1) b64 = b64.split(",")[1];
      b64 = b64.replace(/\s+/g, "");
      if (!b64 || b64.length > Math.ceil((MAX_SINGLE_BYTES * 4) / 3) + 16) {
        return jsonOut({ status: "error", message: "Empty or oversized attachment payload." });
      }
      var decoded = Utilities.base64Decode(b64);
      if (decoded.length === 0 || decoded.length > MAX_SINGLE_BYTES) {
        return jsonOut({ status: "error", message: "Attachment exceeds 10 MB limit." });
      }
      totalBytes += decoded.length;
      if (totalBytes > MAX_TOTAL_BYTES) {
        return jsonOut({ status: "error", message: "Combined attachments exceed 15 MB limit." });
      }
      if (!hasExpectedMagicBytes(decoded, mime)) {
        return jsonOut({ status: "error", message: "Attachment file signature does not match declared MIME type." });
      }
      var ext = mime === "application/zip" ? "zip" : mime === "image/jpeg" ? "jpg" : mime === "image/png" ? "png" : "pdf";
      blobs.push(Utilities.newBlob(decoded, mime, sanitizeFileName(att.name, ext)));
    }

    var mailOptions = {
      to: toEmail,
      subject: subject,
      body: textBody,
    };
    if (blobs.length > 0) {
      mailOptions.attachments = blobs;
    }
    var replyToRaw = String(payload.replyTo || "").replace(/[\r\n]+/g, "").trim().toLowerCase();
    if (replyToRaw && replyToRaw.indexOf("@") !== -1 && replyToRaw.indexOf(",") === -1 && replyToRaw.indexOf(";") === -1) {
      mailOptions.replyTo = replyToRaw;
    }
    var senderName = String(payload.senderName || "").replace(/[\r\n]+/g, " ").trim().slice(0, 120);
    if (senderName) {
      mailOptions.name = senderName;
    }
    if (htmlBody) {
      mailOptions.htmlBody = htmlBody;
    }

    MailApp.sendEmail(mailOptions);
    if (cacheKey) {
      try { scriptCache.put(cacheKey, "1", 600); } catch (cacheErr) {}
    }

    var afterQuota = MailApp.getRemainingDailyQuota();
    return jsonOut({
      status: "success",
      remainingQuota: afterQuota,
      message: "Sent certificate ZIP to " + toEmail + " (" + afterQuota + " emails left today).",
    });
  } catch (err) {
    var errText = String(err || "");
    Logger.log("CollegeMailer error: " + errText);
    var isRateLimit = /too many times|service invoked too many|rate limit|quota/i.test(errText);
    return jsonOut({
      status: isRateLimit ? "rate_limited" : "error",
      message: isRateLimit
        ? "Google Apps Script mail rate limit reached. Retry shortly."
        : "College mailer failed to send email.",
    });
  }
}
