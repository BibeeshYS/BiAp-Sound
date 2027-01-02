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
 * - Accepts known Indian UPI & banking app packages (plus banking/UPI package keywords).
 * - For SMS apps, strictly requires official Indian DLT/bank sender headers or
 *   official 5-6 digit bank shortcodes (with banking context), and blocks personal
 *   7+ digit phone numbers or contact chats.
 * - Blocks OTPs, outgoing debits, and payment collect requests.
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
        public final boolean hasUtr;

        public ParsedPayment(
            double amount,
            String provider,
            String payerName,
            String referenceId,
            String sourceType,
            String rawText,
            String dedupKey
        ) {
            this(amount, provider, payerName, referenceId, sourceType, rawText, dedupKey, referenceId != null && !referenceId.isEmpty());
        }

        public ParsedPayment(
            double amount,
            String provider,
            String payerName,
            String referenceId,
            String sourceType,
            String rawText,
            String dedupKey,
            boolean hasUtr
        ) {
            this.amount = amount;
            this.provider = provider;
            this.payerName = payerName;
            this.referenceId = referenceId;
            this.sourceType = sourceType;
            this.rawText = rawText;
            this.dedupKey = dedupKey;
            this.hasUtr = hasUtr;
        }
    }

    public static final class ParseOutcome {
        public final ParsedPayment payment;
        public final String reason;

        public ParseOutcome(ParsedPayment payment, String reason) {
            this.payment = payment;
            this.reason = reason;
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
        "com.enstage.wibmo.hdfc",                     // HDFC PayZapp
        "com.upi.axispay",                            // Axis Pay
        "com.sbi.upi",                                // BHIM SBI Pay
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
        "com.boi.ua.android",                         // BOI Mobile
        "com.tatadigital.tcp",                        // Tata Neu UPI
        "com.flipkart.android"                        // Flipkart UPI
    ));

    private static final String[] UPI_BANK_PACKAGE_HINTS = new String[] {
        "paisa", "phonepe", "paytm", "bharatpe", "npci", "upi",
        "bank", "bnk", "hdfc", "icici", "sbi", "axis", "kotak",
        "canara", "baroda", "fedmobile", "federal", "sibmobile",
        "indus", "idfc", "payzapp", "imobile", "yono", "bhim",
        "mobikwik", "freecharge", "cred", "jupiter", "epifi"
    };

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
        "com.xiaomi.mms",
        "com.vivo.mms",
        "com.hihonor.mms",
        "com.huawei.mms",
        "com.realme.mms",
        "com.motorola.messaging",
        "com.sec.android.app.mms",
        "com.sonyericsson.conversations",
        "com.transsion.mms",
        "com.microsoft.android.smsorganizer",
        "com.truecaller"
    ));

    private static final Set<String> EXCLUDED_CHAT_PACKAGES = new HashSet<>(Arrays.asList(
        "com.whatsapp",
        "com.whatsapp.w4b",
        "org.telegram.messenger",
        "com.instagram.android",
        "com.facebook.orca",
        "com.snapchat.android",
        "com.discord",
        "com.google.android.gm"
    ));

    // Official Indian TRAI DLT transactional header format:
    // e.g. VM-HDFCBK, AD-SBIUPI-S, AX-SIB-S, JD-ICICIB-T, 50-HDFCBK-S, AX-FED-BNK-S
    private static final Pattern DLT_SENDER_PATTERN =
        Pattern.compile("^[A-Z0-9]{2}[-_][A-Z0-9_-]{2,14}(?:[-_][STPG])?$");

    // Carrier-assigned pure alphanumeric DLT sender ID (direct GSM broadcast only; never a human phone number)
    private static final Pattern GSM_ALPHANUMERIC_HEADER_PATTERN =
        Pattern.compile("^(?=(?:.*[A-Z]){2})[A-Z0-9_-]{3,18}$");

    // Official 5-6 digit bank shortcodes in India (e.g. 567676, 56161, 57575)
    private static final Pattern SHORTCODE_PATTERN =
        Pattern.compile("^\\d{5,6}$");

    // Reject personal phone numbers (7+ digits)
    private static final Pattern PHONE_NUMBER_PATTERN =
        Pattern.compile("\\d{7,}");

    private static final String[] BANK_SENDER_TOKENS = new String[] {
        "HDFCBK", "HDFC", "SBIUPI", "SBIPSG", "SBIINB", "CBSSBI", "SBI",
        "ICICIB", "ICICI", "AXISBK", "AXIS", "KOTAKB", "KOTAK",
        "YESBNK", "YESB", "INDUSB", "INDUS", "PNBSMS", "PNB", "BOBSMS", "BOB",
        "CANBNK", "CANARA", "UNIONB", "IDFCFB", "IDFC", "FEDBNK", "FEDERAL",
        "PAYTMB", "PAYTM", "PYTM", "AIRBNK", "AIRTEL", "JIOPAY", "RBLBNK", "RBL",
        "IOBCHN", "IOB", "CENTBK", "CBI", "MAHABK", "BOIIND", "BOI", "UCOBNK", "UCO",
        "SYNBNK", "INDBNK", "KARB", "KBL", "KVBL", "KVB", "KARUR", "KARNATAKA",
        "CUBANK", "CUB", "SIBSMS", "SIB", "SOUTH INDIAN", "BANDHN", "BANDHAN",
        "AUBANK", "IDBIBK", "IDBI", "ESAF", "KGB", "GRAMIN", "EQUITAS",
        "UJJIVAN", "UJJIVN", "CSB", "TMB", "DCB", "DBS", "HSBC", "SCBANK",
        "FINO", "IPPB", "JANA", "JSFB", "SURYOD", "UTKARS", "NSDL", "SARASW",
        "COSMOS", "NKGSB", "SVC", "TJSB", "JANATA", "SLICE", "JUPITR",
        "FEDERL", "FEDB", "SIBL", "KGBANK", "KERALA", "CSBBK", "ESAFBK",
        "CANBNK", "KOTAK", "INDUS", "AXIS", "ICICI", "HDFC", "UBOI", "CBIN",
        "GPAY", "PHONPE", "PHONEPE", "BHARPE", "BHIM", "NPCI", "UPI", "BANK", "BNK"
    };

    private static final Pattern BANK_BODY_CONTEXT_PATTERN = Pattern.compile(
        "\\b(a/c|acct|account|upi|utr|ref(?:\\.?\\s*(?:no|id)\\.?)?|refno|vpa|imps|neft|rtgs|bank)\\b",
        Pattern.CASE_INSENSITIVE
    );

    // Explicit OTP / login code messages (always blocked)
    private static final Pattern STRICT_OTP_PATTERN = Pattern.compile(
        "\\b(one[\\s-]?time\\s+password|verification\\s+code|login\\s+code|passcode|your\\s+otp\\s+(?:is|for)|otp\\s+(?:is|for|to)\\b|\\bis\\s+your\\s+otp\\b|use\\s+otp\\b|enter\\s+otp\\b|otp\\s*[:\\-]\\s*\\d{4,8}|pin\\s+is\\s+\\d|cvv\\s+is)\\b",
        Pattern.CASE_INSENSITIVE
    );

    // Soft OTP/security keywords (may appear in anti-fraud footers like "Never share OTP/PIN" on real credit SMS)
    private static final Pattern SOFT_OTP_PATTERN = Pattern.compile(
        "\\b(otp|do\\s+not\\s+share|never\\s+share|pin\\s+is|cvv)\\b",
        Pattern.CASE_INSENSITIVE
    );

    // Hard outgoing / failed / request indicators that are never incoming credits
    private static final Pattern HARD_DEBIT_PATTERN = Pattern.compile(
        "\\b(debited|deducted|spent|withdrawn|you\\s+paid|you\\s+sent|debit\\s+alert|collect\\s+request|has\\s+requested|requesting\\s+money|autopay\\s+mandate|payment\\s+declined|transaction\\s+declined|was\\s+declined|payment\\s+failed|transaction\\s+failed|has\\s+failed|has\\s+been\\s+reversed|is\\s+reversed|was\\s+reversed)\\b",
        Pattern.CASE_INSENSITIVE
    );

    // Strip anti-fraud disclaimer tails ("If not done by you...", "report unauthorized...") before debit checks
    private static final Pattern DISCLAIMER_TAIL_PATTERN = Pattern.compile(
        "\\b(?:if\\s+(?:not\\s+(?:done|initiated|authorized)|this\\s+was\\s+not|debited\\s+(?:in\\s+error|wrongly|by\\s+mistake)|you\\s+have\\s+not)|in\\s+case\\s+(?:not\\s+done|of\\s+dispute|you\\s+did\\s+not)|not\\s+you\\s*\\?|to\\s+report\\s+(?:unauthorized|fraud)|for\\s+(?:dispute|queries|any\\s+issue)).*$",
        Pattern.CASE_INSENSITIVE
    );

    // Outgoing transfer phrases unless explicitly directed to your own account
    private static final Pattern SOFT_OUTGOING_PATTERN = Pattern.compile(
        "\\b(?:paid\\s+to|sent\\s+to|transferred\\s+to)\\s+(?!your\\b|you\\b|a/c\\b|acct\\b)",
        Pattern.CASE_INSENSITIVE
    );

    private static final Pattern CREDIT_PATTERN = Pattern.compile(
        "\\b(credited|crdtd\\.?|crdt\\.?|received|recd\\.?|recvd\\.?|deposited|paid\\s+you|paid\\s+to\\s+you|sent\\s+you|sent\\s+to\\s+you|has\\s+paid|has\\s+sent\\s+(?:you\\s+)?(?:rs\\.?|inr\\.?|₹)|money\\s+received|payment\\s+received|received\\s+from|credited\\s+by|credited\\s+with|credited\\s+to|credit\\s*(?:by|of|for|to|with|in|alert|:|rs\\.?|inr\\.?|₹)|has\\s+a\\s+credit|cr\\.?(?:\\s*(?:by|to|of|with|for|in|rs\\.?|inr\\.?|₹|\\d|[:\\-]))|upi[\\s\\-/]*cr\\b|imps[\\s\\-/]*cr\\b|amt\\s+credited|upi\\s+credit|transferred\\s+to\\s+your|settled\\s+to\\s+your|added\\s+to\\s+your|money\\s+transfer\\s*[:\\-]\\s*(?:rs\\.?|inr\\.?|₹))",
        Pattern.CASE_INSENSITIVE
    );

    // Strip trailing available/total/closing balance so "credited by 1.00. Bal:Rs 500" extracts 1.00, not 500
    private static final Pattern BALANCE_TAIL_PATTERN = Pattern.compile(
        "(?:\\b(?:avl\\.?|avail\\.?|available|total|clear|closing|curr(?:ent)?)\\s*bal(?:ance)?|\\bavlbal|\\bbal(?:ance)?\\s*(?:is|:|-|rs\\.?|inr\\.?|₹)).*$",
        Pattern.CASE_INSENSITIVE
    );

    private static final Pattern[] AMOUNT_PATTERNS = new Pattern[] {
        // Explicit currency prefix: Rs. 250.00, Re. 1.00, INR 1250.50, INR.500, Rs:250, ₹1,00,000
        Pattern.compile("(?:\\bre\\.?|rs\\.?|inr\\.?|₹)[:\\s]*([0-9]+(?:,[0-9]{2,3})*(?:\\.[0-9]{1,2})?)", Pattern.CASE_INSENSITIVE),
        // SBI & Indian bank format without currency symbol: "credited by 1.00", "credited with 1250.50", "received 250"
        Pattern.compile("(?:received|recd\\.?|recvd\\.?|credited|deposited|paid\\s+you|sent\\s+you|cr\\.?)\\s+(?:(?:by|with|of|for)\\s+)?(?:\\bre\\.?|rs\\.?|inr\\.?|₹)?[:\\s]*([0-9]+(?:,[0-9]{2,3})*(?:\\.[0-9]{1,2})?)", Pattern.CASE_INSENSITIVE),
        // Prefix-less amount before credit verb: "100.00 credited to A/c", "1.00 Cr to A/c"
        Pattern.compile("(?:^|[\\s:])([0-9]+(?:,[0-9]{2,3})*(?:\\.[0-9]{1,2})?)\\s+(?:has\\s+been\\s+|is\\s+)?(?:credited|deposited|received|recd\\.?|cr\\.?\\s*(?:to|in|by))\\b", Pattern.CASE_INSENSITIVE),
        // Currency suffix: 250 Rs, 1250.50 INR, 50 rupees
        Pattern.compile("([0-9]+(?:,[0-9]{2,3})*(?:\\.[0-9]{1,2})?)\\s*(?:rs\\.?|inr\\.?|rupees?|₹)", Pattern.CASE_INSENSITIVE)
    };

    private static final Pattern UTR_PATTERN = Pattern.compile(
        "(?:utr|upi\\s*ref(?:\\.?\\s*(?:no|id)\\.?)?|ref(?:\\.?\\s*(?:no|id)\\.?)?|refno|rrn|txn\\s*(?:id|ref))[:\\s#-]*([A-Za-z0-9]{8,24})|\\b(?:upi|imps)(?:[/\\-:]+(?:p2a|p2m|p2p|cr|dr))?[/\\-:]+(\\d{10,20})\\b",
        Pattern.CASE_INSENSITIVE
    );

    // Fallback bare 12-digit UTR (NPCI standard) when not preceded by helpline/call/toll/+91
    private static final Pattern BARE_12_DIGIT_UTR_PATTERN = Pattern.compile(
        "(?<!\\+)(?<!\\d)(\\d{12})(?!\\d)"
    );
    private static final Pattern HELPLINE_BEFORE_PATTERN = Pattern.compile(
        "(?:call|dial|helpline|toll[\\s-]?free|sms|contact|ph|tel|\\+91)\\s*[:\\-]?\\s*$",
        Pattern.CASE_INSENSITIVE
    );

    private static final Pattern HAS_DIGIT_PATTERN = Pattern.compile("\\d");

    private static final Pattern PAYER_PAID_YOU_PATTERN = Pattern.compile(
        "^([A-Za-z][A-Za-z0-9 .]{1,36}?)\\s+(?:paid\\s+you|sent\\s+you|has\\s+paid)",
        Pattern.CASE_INSENSITIVE
    );

    private static final Pattern PAYER_FROM_PATTERN = Pattern.compile(
        "\\bfrom\\s+(?:vpa\\s+)?([A-Za-z][A-Za-z0-9 .@_-]{1,36}?)(?:\\s+(?:on|via|ref|refno|utr|upi|to\\s+a/c|to|in|at|for|using|with|linked)|[.,;]|$)",
        Pattern.CASE_INSENSITIVE
    );

    private static final Pattern PAYER_BY_PATTERN = Pattern.compile(
        "\\bby\\s+(?:vpa\\s+)?([A-Za-z][A-Za-z0-9 .@_-]{1,36}?)(?:\\s+(?:from|on|via|ref|refno|utr|upi|to\\s+a/c|to|in|at|for|using|with|linked)|[.,;]|$)",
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
        return parseWithReason(packageName, title, "", body, allowUpiApps, allowBankSms).payment;
    }

    public static ParseOutcome parseWithReason(
        String packageName,
        String title,
        String altSender,
        String body,
        boolean allowUpiApps,
        boolean allowBankSms
    ) {
        if (packageName == null || packageName.isEmpty()) {
            return new ParseOutcome(null, "empty_pkg");
        }

        String lowerPkg = packageName.toLowerCase(Locale.ROOT);
        if (EXCLUDED_CHAT_PACKAGES.contains(lowerPkg)) {
            return new ParseOutcome(null, "excluded_chat");
        }

        boolean isDirectSmsBroadcast = "sms_broadcast".equals(lowerPkg) || "sms_inbox".equals(lowerPkg);
        boolean isSmsApp = isDirectSmsBroadcast || isSmsAppPackage(packageName, lowerPkg);
        boolean isUpiApp = !isSmsApp && isUpiOrBankPackage(packageName, lowerPkg);

        if (isUpiApp && !allowUpiApps) return new ParseOutcome(null, "upi_disabled");
        if (isSmsApp && !allowBankSms) return new ParseOutcome(null, "sms_disabled");
        if (!isUpiApp && !isSmsApp) return new ParseOutcome(null, "ignored_pkg:" + packageName);

        String safeTitle = title == null ? "" : title.trim();
        String safeAlt = altSender == null ? "" : altSender.trim();
        String safeBody = body == null ? "" : body.trim();
        String combined = (safeTitle + " " + safeBody).trim();
        if (combined.length() < 6) {
            return new ParseOutcome(null, "too_short");
        }

        // For SMS notifications/broadcasts, strictly verify the sender is a bank/UPI header and NOT a personal number
        if (isSmsApp) {
            boolean senderOk =
                isOfficialBankSmsSender(safeTitle, safeBody, isDirectSmsBroadcast) ||
                (!safeAlt.isEmpty() && isOfficialBankSmsSender(safeAlt, safeBody, isDirectSmsBroadcast));
            if (!senderOk) {
                return new ParseOutcome(null, "ignored_sender:" + safeTitle);
            }
        }

        // Always block explicit OTPs and outgoing debits/requests (ignoring anti-fraud disclaimer footers)
        String withoutDisclaimer = DISCLAIMER_TAIL_PATTERN.matcher(combined).replaceAll("").trim();
        if (withoutDisclaimer.isEmpty()) {
            withoutDisclaimer = combined;
        }
        if (STRICT_OTP_PATTERN.matcher(withoutDisclaimer).find()) {
            return new ParseOutcome(null, "blocked_otp");
        }
        if (HARD_DEBIT_PATTERN.matcher(withoutDisclaimer).find()) {
            return new ParseOutcome(null, "blocked_debit");
        }

        // Must clearly state a credit / received payment
        boolean hasCredit = CREDIT_PATTERN.matcher(withoutDisclaimer).find();
        if (!hasCredit) {
            if (SOFT_OTP_PATTERN.matcher(combined).find()) {
                return new ParseOutcome(null, "blocked_otp");
            }
            return new ParseOutcome(null, "no_credit_keyword");
        }

        // Guard against outgoing phrases unless message explicitly confirms incoming credit
        if (SOFT_OUTGOING_PATTERN.matcher(withoutDisclaimer).find()
            && !withoutDisclaimer.toLowerCase(Locale.ROOT).contains("credited")
            && !withoutDisclaimer.toLowerCase(Locale.ROOT).contains("received")
            && !withoutDisclaimer.toLowerCase(Locale.ROOT).contains("recd")) {
            return new ParseOutcome(null, "blocked_outgoing");
        }

        double amount = extractAmount(combined);
        if (amount <= 0 || amount > 10_000_000d) {
            if (SOFT_OTP_PATTERN.matcher(combined).find()) {
                return new ParseOutcome(null, "blocked_otp");
            }
            return new ParseOutcome(null, "no_amount_found");
        }

        String provider = resolveProvider(packageName, combined);
        String referenceId = extractReferenceId(combined);
        String payerName = extractPayerName(safeTitle, safeBody);
        String sourceType = isUpiApp ? "upi_app" : "bank_sms";
        boolean hasUtr = !referenceId.isEmpty();

        String dedupKey;
        if (hasUtr) {
            dedupKey = "utr:" + referenceId.toUpperCase(Locale.ROOT);
        } else {
            // Use body text when present so direct SMS broadcast (AX-HDFCBK-S) and Verified SMS notification (HDFC Bank) share the exact same key
            String dedupBasis = !safeBody.isEmpty() ? safeBody : combined;
            String normalizedBody = dedupBasis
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

        ParsedPayment parsed = new ParsedPayment(
            amount,
            provider,
            payerName,
            referenceId,
            sourceType,
            combined.length() > 280 ? combined.substring(0, 280) : combined,
            dedupKey,
            hasUtr
        );
        return new ParseOutcome(parsed, "matched:" + amount);
    }

    private static boolean isSmsAppPackage(String packageName, String lowerPkg) {
        if ("sms_broadcast".equals(lowerPkg) || "sms_inbox".equals(lowerPkg)) return true;
        if (SMS_APP_PACKAGES.contains(packageName)) return true;
        return lowerPkg.endsWith(".mms")
            || lowerPkg.endsWith(".messaging")
            || lowerPkg.endsWith(".message")
            || lowerPkg.contains("smsorganizer")
            || lowerPkg.contains(".sms.")
            || lowerPkg.endsWith(".sms")
            || lowerPkg.contains("conversations");
    }

    private static boolean isUpiOrBankPackage(String packageName, String lowerPkg) {
        if (UPI_APP_PACKAGES.contains(packageName)) return true;
        for (String hint : UPI_BANK_PACKAGE_HINTS) {
            if (lowerPkg.contains(hint)) {
                return true;
            }
        }
        return false;
    }

    public static boolean isOfficialBankSmsSender(String senderRaw) {
        return isOfficialBankSmsSender(senderRaw, "", false);
    }

    public static boolean isOfficialBankSmsSender(String senderRaw, String bodyRaw) {
        return isOfficialBankSmsSender(senderRaw, bodyRaw, false);
    }

    public static boolean isOfficialBankSmsSender(
        String senderRaw,
        String bodyRaw,
        boolean isDirectGsmBroadcast
    ) {
        if (senderRaw == null) return false;
        String sender = senderRaw.trim().toUpperCase(Locale.ROOT);
        if (sender.length() < 3 || sender.length() > 40) return false;

        // Personal mobile numbers always contain 7+ consecutive digits
        if (PHONE_NUMBER_PATTERN.matcher(sender).find()) return false;

        // Check known bank/UPI transactional tokens
        for (String token : BANK_SENDER_TOKENS) {
            if (sender.contains(token)) {
                return true;
            }
        }

        // Official Indian TRAI DLT header format (e.g., AX-INDUSB, VM-HDFCBK-S, CP-SIB-S, 50-HDFCBK-S)
        if (DLT_SENDER_PATTERN.matcher(sender).matches()) {
            return true;
        }

        // Official 5-6 digit Indian bank SMS shortcodes (e.g. 567676, 56161) only with banking body context
        if (SHORTCODE_PATTERN.matcher(sender).matches() && bodyRaw != null) {
            return BANK_BODY_CONTEXT_PATTERN.matcher(bodyRaw).find();
        }

        // Direct GSM SMS broadcasts deliver raw carrier originatingAddress (never Contact display names).
        // Any pure alphanumeric DLT sender ID (no spaces, 2+ letters, no 7+ digit phone number)
        // combined with clear banking context in the SMS body is an official telecom-registered bank/business header.
        if (isDirectGsmBroadcast
            && GSM_ALPHANUMERIC_HEADER_PATTERN.matcher(sender).matches()
            && bodyRaw != null
            && BANK_BODY_CONTEXT_PATTERN.matcher(bodyRaw).find()) {
            return true;
        }

        return false;
    }

    private static double extractAmount(String text) {
        String primary = BALANCE_TAIL_PATTERN.matcher(text).replaceAll("").trim();
        double val = extractAmountFromSlice(primary);
        if (val > 0) return val;
        return extractAmountFromSlice(text);
    }

    private static double extractAmountFromSlice(String text) {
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
        while (matcher.find()) {
            String ref = matcher.group(1) != null ? matcher.group(1) : matcher.group(2);
            if (ref != null) {
                String trimmed = ref.trim();
                if (HAS_DIGIT_PATTERN.matcher(trimmed).find()) {
                    return trimmed;
                }
            }
        }
        // Fallback: NPCI standard 12-digit UTR (skipping phone/helpline numbers)
        Matcher bareMatcher = BARE_12_DIGIT_UTR_PATTERN.matcher(text);
        while (bareMatcher.find()) {
            int start = bareMatcher.start(1);
            String prefix = text.substring(Math.max(0, start - 20), start);
            if (HELPLINE_BEFORE_PATTERN.matcher(prefix).find()) {
                continue;
            }
            return bareMatcher.group(1);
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
        while (fromMatcher.find()) {
            String candidate = cleanPayer(fromMatcher.group(1));
            if (!candidate.isEmpty()) return candidate;
        }

        Matcher byMatcher = PAYER_BY_PATTERN.matcher(body);
        while (byMatcher.find()) {
            String candidate = cleanPayer(byMatcher.group(1));
            if (!candidate.isEmpty()) return candidate;
        }

        return "";
    }

    private static String cleanPayer(String raw) {
        if (raw == null) return "";
        String cleaned = raw.trim().replaceAll("\\s+", " ");
        String lower = cleaned.toLowerCase(Locale.ROOT);
        if (
            lower.length() < 2 ||
            lower.equals("rs") ||
            lower.equals("rs.") ||
            lower.equals("inr") ||
            lower.equals("rupee") ||
            lower.equals("rupees") ||
            lower.equals("upi") ||
            lower.equals("imps") ||
            lower.equals("neft") ||
            lower.equals("rtgs") ||
            lower.equals("transfer") ||
            lower.equals("cash") ||
            lower.equals("cheque") ||
            lower.equals("bank") ||
            lower.equals("vpa") ||
            lower.equals("ref") ||
            lower.equals("refno") ||
            lower.equals("utr") ||
            lower.equals("your") ||
            lower.equals("account") ||
            lower.equals("your account") ||
            lower.startsWith("rs ") ||
            lower.startsWith("rs.") ||
            lower.startsWith("inr ") ||
            lower.startsWith("a/c") ||
            lower.startsWith("acct")
        ) {
            return "";
        }
        cleaned = formatPayerNameForSpeech(cleaned);
        if (cleaned.length() > 40) {
            return cleaned.substring(0, 40).trim();
        }
        return cleaned;
    }

    /**
     * Normalizes payer names from bank SMS / UPI notifications (frequently sent in ALL CAPS
     * like "ANANYA" or as VPA handles like "ananya.nair99@okaxis") into natural Title Case
     * so Android TTS pronounces them as words ("Ananya") instead of spelling letter-by-letter.
     */
    public static String formatPayerNameForSpeech(String raw) {
        if (raw == null) return "";
        String value = raw.trim();
        if (value.isEmpty()) return "";

        boolean isVpa = value.contains("@");
        if (isVpa) {
            int atIdx = value.indexOf('@');
            String handle = atIdx > 0 ? value.substring(0, atIdx) : "";
            String handleLettersOnly = handle.replaceAll("[^\\p{L}]", "");
            if (handleLettersOnly.length() < 2) {
                return "";
            }
            value = handle;
        }

        // Replace separators often present in UPI IDs / bank SMS with spaces
        value = value.replaceAll("[_\\-./]+", " ");
        value = value.replaceAll("\\s+", " ").trim();
        if (value.isEmpty()) return "";

        String[] tokens = value.split(" ");
        StringBuilder out = new StringBuilder();
        for (String rawToken : tokens) {
            if (rawToken == null || rawToken.isEmpty()) continue;

            String token = rawToken.replaceAll("^[^\\p{L}\\p{M}\\p{N}]+|[^\\p{L}\\p{M}\\p{N}]+$", "");
            if (token.isEmpty()) continue;

            // Strip trailing digits glued onto a name token (e.g. "ANANYA9876" -> "ANANYA")
            if (isVpa) {
                String stripped = token.replaceAll("\\d+", "");
                if (!stripped.isEmpty()) {
                    token = stripped;
                } else {
                    continue;
                }
            } else if (token.matches("^[\\p{L}]{3,}\\d{2,}$")) {
                token = token.replaceAll("\\d+$", "");
            }

            String normalizedToken = normalizeWordCasing(token);
            if (normalizedToken.isEmpty()) continue;

            if (out.length() > 0) {
                out.append(' ');
            }
            out.append(normalizedToken);
        }

        return out.toString().trim();
    }

    private static String normalizeWordCasing(String word) {
        int letterCount = 0;
        boolean hasUpper = false;
        boolean hasLower = false;

        for (int i = 0; i < word.length(); i++) {
            char c = word.charAt(i);
            if (Character.isLetter(c)) {
                letterCount++;
                if (Character.isUpperCase(c)) {
                    hasUpper = true;
                } else if (Character.isLowerCase(c)) {
                    hasLower = true;
                }
            }
        }

        // Preserve single-letter initials (e.g. "K") and non-cased scripts (Hindi/Tamil/etc.)
        if (letterCount == 0 || (letterCount == 1 && hasUpper)) {
            return word;
        }

        // Convert ALL-CAPS ("ANANYA") or all-lowercase ("ananya") to Title Case ("Ananya").
        // Preserve intentional mixed case ("Ananya", "DeSouza", "McDonald").
        if ((hasUpper && !hasLower) || (!hasUpper && hasLower)) {
            String lower = word.toLowerCase(Locale.ROOT);
            int firstLetterIdx = -1;
            for (int i = 0; i < lower.length(); i++) {
                if (Character.isLetter(lower.charAt(i))) {
                    firstLetterIdx = i;
                    break;
                }
            }
            if (firstLetterIdx < 0) return lower;
            return lower.substring(0, firstLetterIdx)
                + Character.toUpperCase(lower.charAt(firstLetterIdx))
                + lower.substring(firstLetterIdx + 1);
        }

        return word;
    }

    private static String resolveProvider(String packageName, String combined) {
        String lowerPkg = packageName.toLowerCase(Locale.ROOT);
        if (lowerPkg.contains("paisa")) return "Google Pay";
        if (lowerPkg.contains("phonepe")) return "PhonePe";
        if (lowerPkg.contains("paytm")) return "Paytm";
        if (lowerPkg.contains("npci.upiapp")) return "BHIM";
        if (lowerPkg.contains("bharatpe")) return "BharatPe";
        if (lowerPkg.contains("amazon")) return "Amazon Pay";
        if (lowerPkg.contains("dreamplug")) return "CRED";
        if (lowerPkg.contains("super.payments")) return "super.money";

        String lower = combined.toLowerCase(Locale.ROOT);
        if (lower.contains("google pay") || lower.contains("gpay")) return "Google Pay";
        if (lower.contains("phonepe")) return "PhonePe";
        if (lower.contains("paytm")) return "Paytm";
        if (lower.contains("bhim")) return "BHIM";
        if (lower.contains("amazon pay")) return "Amazon Pay";
        return "Bank UPI";
    }
}
