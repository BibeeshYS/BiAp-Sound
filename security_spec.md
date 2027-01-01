# BiAp Sound Firestore Security Specification

## 1. Data Invariants

1. **Merchant Ownership & Owner Admin Isolation**: A `MerchantProfile` document at `/merchants/{merchantId}` can only be read by its owner (`merchantId == request.auth.uid`) or verified Owner Admin (`isOwnerAdmin()`). Listing `/merchants` is strictly restricted to `isOwnerAdmin()` to protect seller PII (`mobileNumber`, `sellerEmail`).
2. **One-Time 15-Day Free Trial & Owner-Only Validity Control**:
   - On `create` of `/merchants/{merchantId}`, `registrationComplete` MUST be `false`, `subscriptionStatus` MUST be `"inactive"` (or omitted), `subscriptionValidUntilMs` MUST be `0` (or omitted), and `subscriptionPlanLabel` MUST be `""` (or omitted).
   - Exactly ONCE per account — during the initial transition from `existing().registrationComplete == false` to `incoming().registrationComplete == true` when no prior validity exists (`subscriptionValidUntilMs == 0` and `subscriptionStatus == 'inactive'`) — the seller may activate the bounded **15-Day Free Trial** (`subscriptionStatus == 'active'`, `subscriptionPlanLabel == '15 Days Free Trial'`, `request.time.toMillis() < subscriptionValidUntilMs <= request.time.toMillis() + 1296900000`).
   - Once `registrationComplete == true`, a seller can NEVER revert `registrationComplete` to `false` and can NEVER self-grant or extend `subscriptionStatus`, `subscriptionValidUntilMs`, or `subscriptionPlanLabel`. Only `isOwnerAdmin()` can mutate validity thereafter.
3. **3-Day Recharge Window Enforcement (`/rechargeRequests/{requestId}`)**:
   - Sellers can only create `"pending"` recharge requests for their own `sellerId == request.auth.uid` when their parent `/merchants/{uid}` exists AND their validity is either inactive/expired OR within 3 days of expiry (`subscriptionValidUntilMs <= request.time.toMillis() + 259800000`).
   - Sellers with more than 3 days of active validity remaining are strictly blocked (`PERMISSION_DENIED`) from submitting recharge requests.
   - Sellers can only read/list their own requests (`resource.data.sellerId == request.auth.uid`). Only `isOwnerAdmin()` can approve or reject requests.
4. **Owner-Only Prepaid Config (`/appConfig/subscription`)**: Signed-in sellers can `get` `/appConfig/subscription` to view plans and configurable UPI details (`allow list: if false`). Only `isOwnerAdmin()` can create or update it.
5. **Master Gate Relational Integrity**: Every `Payment` document at `/merchants/{merchantId}/payments/{paymentId}` MUST belong to an existing parent `/merchants/{merchantId}` whose `ownerId == request.auth.uid`.
6. **Immutable Financial Ledger & Terminal State Locking**: Payment amounts/UTRs/timestamps are immutable; once `"refunded"`, payments are terminal.
7. **Strict Server Timestamps & Path Hardening**: `createdAt` on create and `updatedAt` on create/update must strictly equal `request.time`. All document IDs match `^[a-zA-Z0-9_\-]+$` (`<= 128` chars) and every string enforces explicit `size()` limits.

## 2. The "Dirty Dozen" Adversarial Payloads

| # | Attack Vector | Target Path | Malicious Payload / Operation | Expected Result |
| - | ------------- | ----------- | ----------------------------- | --------------- |
| 1 | **Identity Spoofing (Merchant)** | `/merchants/victim_uid` (create) | `{ ownerId: "victim_uid", shopName: "Spoof", ... }` by `attacker_uid` | `PERMISSION_DENIED` |
| 2 | **Shadow Field Injection (Merchant)** | `/merchants/attacker_uid` (create) | Valid MerchantProfile + `{ isAdmin: true }` | `PERMISSION_DENIED` |
| 3 | **Self-Granted Validity on Create** | `/merchants/attacker_uid` (create) | Valid MerchantProfile + `{ registrationComplete: true, subscriptionStatus: "active", subscriptionValidUntilMs: 9999999999999 }` | `PERMISSION_DENIED` |
| 4 | **Forged Trial Duration (>15 Days) on Registration** | `/merchants/seller_uid` (update) | Initial registration setting `subscriptionValidUntilMs: now + 90 days` | `PERMISSION_DENIED` |
| 5 | **Re-Triggering Free Trial After Registration** | `/merchants/seller_uid` (update) | Already registered seller sets `registrationComplete: false` or re-grants 15-day trial | `PERMISSION_DENIED` |
| 6 | **Early Recharge Request (>3 Days Before Expiry)** | `/rechargeRequests/req_early` (create) | Active seller with 12 days remaining attempts to create a recharge request | `PERMISSION_DENIED` |
| 7 | **Seller Listing All Merchants (PII Scrape)** | `/merchants` (list) | Non-admin seller queries `/merchants` | `PERMISSION_DENIED` |
| 8 | **Seller Modifying Subscription Config** | `/appConfig/subscription` (update) | Non-admin sets `{ prepaidEnabled: false }` or hijacks `billingUpiId` | `PERMISSION_DENIED` |
| 9 | **Seller Self-Approving Recharge Request** | `/rechargeRequests/req_1` (update) | Seller updates `{ status: "approved" }` on their own request | `PERMISSION_DENIED` |
| 10 | **Unverified Admin Email Spoofing** | `/appConfig/subscription` (update) | Token with `email == "bibeeshys@gmail.com"` and `email_verified: false` | `PERMISSION_DENIED` |
| 11 | **Immutable Payment Tampering / Terminal Reversal** | `/merchants/user_uid/payments/pay_5` (update) | Seller mutates `amount` or `status: "refunded" -> "received"` | `PERMISSION_DENIED` |
| 12 | **Path ID Poisoning / Oversized String** | `/rechargeRequests/bad$id` (create) | Invalid chars in doc ID or 10,000-char string payload | `PERMISSION_DENIED` |
