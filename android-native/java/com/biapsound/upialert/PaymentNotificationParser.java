package com.biapsound.upialert;

import java.util.Arrays;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Strictly filters incoming Android notifications so only genuine incoming
 * UPI / bank payment credits trigger voice alerts.
 *
 * - Accepts known Indian UPI & banking app packages.
 * - For SMS apps, strictly requires official DLT/bank sender headers and
 *   rejects personal 10-digit mobile numbers or contact names.
 * - Blocks OTPs, debits, outgoing payments, and payment collect requests.
 */
public final class PaymentNotificationParser {

    public static final class ParsedPayment {
        public final double amount;
        public final String provider;
        public final String payerName;
        public final String referenceId;
        public final String sourceType; // "upi_app" or "bank_sms"
        public final String rawText;
        public final String dedupKey;

        public ParsedPayment(
            double amount,
            String provider,
            String payerName,
            String referenceId,
            String sourceType,
            String rawText,
            String dedupKey
        ) {
            this.amount = amount;
            this.provider = provider;
            this.payerName = payerName;
            this.referenceId = referenceId;
            this.sourceType = sourceType;
            this.rawText = rawText;
            this.dedupKey = dedupKey;
        }
    }

    // Verified UPI and official Indian banking app packages
    private static final Set<String> UPI_APP_PACKAGES = new HashSet<>(Arrays.asList(
        "com.google.android.apps.nbu.paisa.user",     // Google Pay
        "com.google.android.apps.nbu.paisa.merchant", // Google Pay for Business
        "com.phonepe.app",                            // PhonePe
        "com.phonepe.app.business",                   // PhonePe Business
        "net.one97.paytm",                            // Paytm
        "com.paytm.business",                         // Paytm for Business
        "in.org.npci.upiapp",                         // BHIM
        "com.bharatpe.app",                           // BharatPe
        "com.bharatpe.app.merchant",                  // BharatPe Merchant
        "in.amazon.mShop.android.shopping",           // Amazon Pay
        "com.dreamplug.androidapp",                   // CRED
        "money.super.payments",                       // super.money
        "com.naviapp",                                // Navi UPI
        "com.mobikwik_new",                           // MobiKwik
        "com.freecharge.android",                     // Freecharge
        "com.myairtelapp",                            // Airtel Thanks
        "com.jio.myjio",                              // MyJio / JioPay
        "com.fampay.in",                              // FamPay
        "indwin.c3.shareapp",                         // Slice
        "money.jupiter",                              // Jupiter
        "com.epifi.paisa",                            // Fi Money
        "com.sbi.lotusintouch",                       // YONO SBI
        "com.sbi.SBIFreedomPlus",                     // YONO Lite SBI
        "com.snapwork.hdfc",                          // HDFC Bank
        "com.csam.icici.bank.imobile",                // ICICI iMobile
        "com.axis.mobile",                            // Axis Mobile
        "com.msf.kbank.mobile",                       // Kotak Bank
        "com.canarabank.mobility",                    // Canara ai1
        "com.bankofbaroda.mconnect",                  // bob World
        "com.Version1",                               // PNB ONE
        "com.fedmobile",                              // Federal Bank FedMobile
        "com.SIBMobile",                              // South Indian Bank SIB Mirror+
        "com.infrasofttech.indianBank",               // Indian Bank IndOASIS
        "com.infrasoft.uboi",                         // Union Bank Vyom
        "com.mgs.induspsp",                           // IndusInd BHIM/Mobile
        "com.fss.indus",                              // IndusMobile
        "com.idfcfirstbank.optimus",                  // IDFC FIRST Bank
        "in.irisbyyes.app",                           // YES BANK IRIS
        "com.boi.ua.android"                          // BOI Mobile
    ));

    // Standard Android SMS apps (strictly filtered by bank sender ID below)
    private static final Set<String> SMS_APP_PACKAGES = new HashSet<>(Arrays.asList(
        "com.google.android.apps.messaging",
        "com.samsung.android.messaging",
        "com.android.mms",
        "com.android.messaging",
        "com.oneplus.mms",
        "com.coloros.mms",
        "com.oplus.mms",
        "com.miui.mms",
        "com.vivo.mms",
        "com.hihonor.mms",
        "com.huawei.mms",
        "com.realme.mms",
        "com.motorola.messaging",
        "com.microsoft.android.smsorganizer",
        "com.truecaller"
    ));

    // Official Indian TRAI DLT transactional header format: e.g. VM-HDFCBK, AD-SBIUPI, JD-ICICIB-S
    private static final Pattern DLT_SENDER_PATTERN =
        Pattern.compile("^[A-Z]{2}[-\\s]?[A-Z0-9]{4,9}(?:-[STPG])?$");

    // Reject personal phone numbers (7+ digits)
    private static final Pattern PHONE_NUMBER_PATTERN =
        Pattern.compile("\\d{7,}");

    private static final String[] BANK_SENDER_TOKENS = new String[] {
        "HDFCBK", "HDFC", "SBIUPI", "SBIPSG", "SBIINB", "CBSSBI", "SBI",
        "ICICIB", "ICICI", "AXISBK", "AXIS", "KOTAKB", "KOTAK",
        "YESBNK", "INDUSB", "INDUS", "PNBSMS", "PNB", "BOBSMS", "BOB",
        "CANBNK", "CANARA", "UNIONB", "IDFCFB", "IDFC", "FEDBNK", "FEDERAL",
        "PAYTMB", "PAYTM", "AIRBNK", "AIRTEL", "JIOPAY", "RBLBNK",
        "IOBCHN", "CENTBK", "MAHABK", "BOIIND", "UCOBNK", "SYNBNK",
        "INDBNK", "KARB", "CUBANK", "SIBSMS", "SOUTH INDIAN", "BANDHN",
        "AUBANK", "IDBIBK", "IDBI", "ESAF", "KGB", "GRAMIN", "EQUITAS",
        "UJJIVAN", "GPAY", "PHONPE", "PHONEPE", "BHARPE", "UPI", "BANK", "BNK"
    };

    private static final Pattern OTP_PATTERN = Pattern.compile(
        "\\b(otp|one[\\s-]?time\\s+password|verification\\s+code|do\\s+not\\s+share|pin\\s+is|cvv|passcode)\\b",
        Pattern.CASE_INSENSITIVE
    );

    private static final Pattern DEBIT_PATTERN = Pattern.compile(
        "\\b(debited|deducted|spent|withdrawn|paid\\s+to|sent\\s+to|transferred\\s+to|you\\s+paid|you\\s+sent|debit\\s+alert|collect\\s+request|has\\s+requested|requesting\\s+money|autopay\\s+mandate|declined|failed|reversed)\\b",
        Pattern.CASE_INSENSITIVE
    );

    private static final Pattern CREDIT_PATTERN = Pattern.compile(
        "\\b(credited|received|deposited|paid\\s+you|sent\\s+you|has\\s+paid|money\\s+received|payment\\s+received|received\\s+from|credited\\s+by|cr\\.?\\s+by|amt\\s+credited)\\b",
        Pattern.CASE_INSENSITIVE
    );

    private static final Pattern[] AMOUNT_PATTERNS = new Pattern[] {
        Pattern.compile("(?:rs\\.?|inr|₹)\\s*([0-9]{1,3}(?:,[0-9]{2,3})*(?:\\.[0-9]{1,2})?|[0-9]+(?:\\.[0-9]{1,2})?)", Pattern.CASE_INSENSITIVE),
        Pattern.compile("(?:received|credited|deposited|paid\\s+you|sent\\s+you)\\s+(?:rs\\.?|inr|₹)?\\s*([0-9]{1,3}(?:,[0-9]{2,3})*(?:\\.[0-9]{1,2})?|[0-9]+(?:\\.[0-9]{1,2})?)", Pattern.CASE_INSENSITIVE),
        Pattern.compile("([0-9]{1,3}(?:,[0-9]{2,3})*(?:\\.[0-9]{1,2})?|[0-9]+(?:\\.[0-9]{1,2})?)\\s*(?:rs\\.?|inr|rupees?)", Pattern.CASE_INSENSITIVE)
    };

    private static final Pattern UTR_PATTERN = Pattern.compile(
        "(?:utr|upi\\s*ref(?:\\.?\\s*no\\.?)?|ref(?:\\.?\\s*no\\.?)?|rrn|txn\\s*id)[:\\s#-]*([A-Za-z0-9]{8,24})",
        Pattern.CASE_INSENSITIVE
    );

    private static final Pattern PAYER_PAID_YOU_PATTERN = Pattern.compile(
        "^([A-Za-z][A-Za-z0-9 .]{1,36}?)\\s+(?:paid\\s+you|sent\\s+you|has\\s+paid)",
        Pattern.CASE_INSENSITIVE
    );

    private static final Pattern PAYER_FROM_PATTERN = Pattern.compile(
        "(?:from|by)\\s+(?:vpa\\s+)?([A-Za-z][A-Za-z0-9 .@_-]{1,36}?)(?:\\s+(?:on|via|ref|utr|upi|to\\s+a/c|linked)|[.,;]|$)",
        Pattern.CASE_INSENSITIVE
    );

    private PaymentNotificationParser() {}

    public static ParsedPayment parse(
        String packageName,
        String title,
        String body,
        boolean allowUpiApps,
        boolean allowBankSms
    ) {
        if (packageName == null) return null;

        String lowerPkg = packageName.toLowerCase(Locale.ROOT);
        boolean isUpiApp = UPI_APP_PACKAGES.contains(packageName);
        boolean isSmsApp =
            SMS_APP_PACKAGES.contains(packageName) ||
            lowerPkg.endsWith(".mms") ||
            lowerPkg.endsWith(".messaging") ||
            lowerPkg.contains("smsorganizer");

        if (isUpiApp && !allowUpiApps) return null;
        if (isSmsApp && !allowBankSms) return null;
        if (!isUpiApp && !isSmsApp) return null;

        String safeTitle = title == null ? "" : title.trim();
        String safeBody = body == null ? "" : body.trim();
        String combined = (safeTitle + " " + safeBody).trim();
        if (combined.length() < 8) return null;

        // For SMS notifications, strictly verify the sender is a bank/UPI header and NOT a personal number
        if (isSmsApp && !isOfficialBankSmsSender(safeTitle)) {
            return null;
        }

        // Block OTPs and debits/outgoing payments
        if (OTP_PATTERN.matcher(combined).find()) return null;
        if (DEBIT_PATTERN.matcher(combined).find()) return null;

        // Must clearly state a credit / received payment
        if (!CREDIT_PATTERN.matcher(combined).find()) return null;

        double amount = extractAmount(combined);
        if (amount <= 0 || amount > 10_000_000d) return null;

        String provider = resolveProvider(packageName, combined);
        String referenceId = extractReferenceId(combined);
        String payerName = extractPayerName(safeTitle, safeBody);
        String sourceType = isUpiApp ? "upi_app" : "bank_sms";

        String dedupKey;
        if (!referenceId.isEmpty()) {
            dedupKey = "utr:" + referenceId.toUpperCase(Locale.ROOT);
        } else {
            String normalizedBody = combined
                .toLowerCase(Locale.ROOT)
                .replaceAll("\\s+", " ");
            int endIdx = Math.min(normalizedBody.length(), 80);
            dedupKey = String.format(
                Locale.US,
                "%s:%.2f:%s",
                sourceType,
                amount,
                normalizedBody.substring(0, endIdx)
            );
        }

        return new ParsedPayment(
            amount,
            provider,
            payerName,
            referenceId,
            sourceType,
            combined.length() > 280 ? combined.substring(0, 280) : combined,
            dedupKey
        );
    }

    public static boolean isOfficialBankSmsSender(String senderRaw) {
        if (senderRaw == null) return false;
        String sender = senderRaw.trim().toUpperCase(Locale.ROOT);
        if (sender.length() < 3 || sender.length() > 36) return false;

        // Personal mobile numbers always contain 7+ consecutive digits
        if (PHONE_NUMBER_PATTERN.matcher(sender).find()) return false;

        // Check known bank/UPI transactional tokens
        for (String token : BANK_SENDER_TOKENS) {
            if (sender.contains(token)) {
                return true;
            }
        }

        // Fallback: official Indian TRAI DLT header format (e.g., AX-INDUSB, VM-HDFCBK-S)
        return DLT_SENDER_PATTERN.matcher(sender).matches();
    }

    private static double extractAmount(String text) {
        for (Pattern pattern : AMOUNT_PATTERNS) {
            Matcher matcher = pattern.matcher(text);
            if (matcher.find()) {
                String raw = matcher.group(1);
                if (raw != null) {
                    try {
                        double val = Double.parseDouble(raw.replace(",", ""));
                        if (val > 0) {
                            return Math.round(val * 100.0d) / 100.0d;
                        }
                    } catch (NumberFormatException ignored) {
                        // Try next pattern
                    }
                }
            }
        }
        return -1;
    }

    private static String extractReferenceId(String text) {
        Matcher matcher = UTR_PATTERN.matcher(text);
        if (matcher.find()) {
            String ref = matcher.group(1);
            if (ref != null) {
                return ref.trim();
            }
        }
        return "";
    }

    private static String extractPayerName(String title, String body) {
        Matcher titlePaid = PAYER_PAID_YOU_PATTERN.matcher(title);
        if (titlePaid.find()) {
            String candidate = cleanPayer(titlePaid.group(1));
            if (!candidate.isEmpty()) return candidate;
        }

        Matcher bodyPaid = PAYER_PAID_YOU_PATTERN.matcher(body);
        if (bodyPaid.find()) {
            String candidate = cleanPayer(bodyPaid.group(1));
            if (!candidate.isEmpty()) return candidate;
        }

        Matcher fromMatcher = PAYER_FROM_PATTERN.matcher(body);
        if (fromMatcher.find()) {
            String candidate = cleanPayer(fromMatcher.group(1));
            if (!candidate.isEmpty()) return candidate;
        }

        return "";
    }

    private static String cleanPayer(String raw) {
        if (raw == null) return "";
        String cleaned = raw.trim().replaceAll("\\s+", " ");
        String lower = cleaned.toLowerCase(Locale.ROOT);
        if (
            lower.equals("upi") ||
            lower.equals("bank") ||
            lower.equals("account") ||
            lower.equals("your account") ||
            lower.startsWith("a/c") ||
            lower.startsWith("acct")
        ) {
            return "";
        }
        if (cleaned.length() > 40) {
            return cleaned.substring(0, 40).trim();
        }
        return cleaned;
    }

    private static String resolveProvider(String packageName, String combined) {
        if (packageName.contains("paisa")) return "Google Pay";
        if (packageName.contains("phonepe")) return "PhonePe";
        if (packageName.contains("paytm")) return "Paytm";
        if (packageName.contains("npci.upiapp")) return "BHIM";
        if (packageName.contains("bharatpe")) return "BharatPe";
        if (packageName.contains("amazon")) return "Amazon Pay";
        if (packageName.contains("dreamplug")) return "CRED";
        if (packageName.contains("super.payments")) return "super.money";

        String lower = combined.toLowerCase(Locale.ROOT);
        if (lower.contains("google pay") || lower.contains("gpay")) return "Google Pay";
        if (lower.contains("phonepe")) return "PhonePe";
        if (lower.contains("paytm")) return "Paytm";
        if (lower.contains("bhim")) return "BHIM";
        if (lower.contains("amazon pay")) return "Amazon Pay";
        return "Bank UPI";
    }
}
