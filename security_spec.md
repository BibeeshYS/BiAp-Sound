# DhvaniPay Firestore Security Specification

## 1. Data Invariants

1. **Merchant Ownership Isolation**: A `MerchantProfile` document at `/merchants/{merchantId}` can only be read, created, updated, or deleted when `merchantId == request.auth.uid`, `ownerId == request.auth.uid`, and `request.auth.token.email_verified == true`.
2. **Master Gate Relational Integrity**: Every `Payment` document at `/merchants/{merchantId}/payments/{paymentId}` MUST belong to an existing parent `/merchants/{merchantId}` whose `ownerId == request.auth.uid`, and its own `merchantId` and `ownerId` fields MUST match `merchantId` and `request.auth.uid`.
3. **Immutable Financial Ledger Fields**: Once a payment is created, `merchantId`, `ownerId`, `amount`, `currency`, `method`, `provider`, `payerName`, `cardLast4`, `referenceId`, and `createdAt` can never be mutated.
4. **Terminal State Locking**: Payments start in `status == "received"`. Once transitioned to `status == "refunded"`, no further updates are permitted.
5. **Strict Server Timestamps**: `createdAt` on create and `updatedAt` on create/update must strictly equal `request.time`.
6. **Path & Value Hardening**: Every document ID matches `^[a-zA-Z0-9_\-]+$` (`<= 128` chars), every string enforces explicit `size()` limits, and strict `keys().hasAll(...) && keys().hasOnly(...)` rejects all shadow fields.

## 2. The "Dirty Dozen" Adversarial Payloads

| # | Attack Vector | Target Path | Malicious Payload / Operation | Expected Result |
| - | ------------- | ----------- | ----------------------------- | --------------- |
| 1 | **Identity Spoofing (Merchant)** | `/merchants/victim_uid` (create) | `{ ownerId: "victim_uid", shopName: "Spoof", ... }` by `attacker_uid` | `PERMISSION_DENIED` |
| 2 | **Shadow Field Injection (Merchant)** | `/merchants/attacker_uid` (create) | Valid MerchantProfile + `{ isAdmin: true }` | `PERMISSION_DENIED` |
| 3 | **Unverified Email Write** | `/merchants/user_uid` (create) | Valid MerchantProfile with `email_verified: false` | `PERMISSION_DENIED` |
| 4 | **Orphaned Payment Write** | `/merchants/attacker_uid/payments/pay_1` (create) | Valid Payment when parent `/merchants/attacker_uid` does not exist | `PERMISSION_DENIED` |
| 5 | **Cross-Tenant Payment Read** | `/merchants/victim_uid/payments` (list) | `attacker_uid` queries `victim_uid` payments | `PERMISSION_DENIED` |
| 6 | **Negative / Zero Payment Amount** | `/merchants/user_uid/payments/pay_2` (create) | Valid Payment with `amount: -500` | `PERMISSION_DENIED` |
| 7 | **Invalid Method Value Poisoning** | `/merchants/user_uid/payments/pay_3` (create) | Valid Payment with `method: "crypto"` | `PERMISSION_DENIED` |
| 8 | **Client Timestamp Backdating** | `/merchants/user_uid/payments/pay_4` (create) | Valid Payment with client-forged `createdAt` != `request.time` | `PERMISSION_DENIED` |
| 9 | **Immutable Financial Field Tampering** | `/merchants/user_uid/payments/pay_5` (update) | Attempt to change `amount` from `500` to `50000` | `PERMISSION_DENIED` |
| 10 | **Terminal State Reversal** | `/merchants/user_uid/payments/pay_6` (update) | Existing `status: "refunded"`, attempt to change `status: "received"` or edit `note` | `PERMISSION_DENIED` |
| 11 | **Path ID Poisoning** | `/merchants/user_uid/payments/pay$invalid...` (create) | Payment ID containing invalid chars or >128 bytes | `PERMISSION_DENIED` |
| 12 | **Denial-of-Wallet Oversized String** | `/merchants/user_uid/payments/pay_7` (update) | Update `note` with a 10,000-character string | `PERMISSION_DENIED` |
