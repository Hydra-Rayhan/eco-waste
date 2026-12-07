# EcoWaste: Administrator Use Cases (UC-17 to UC-22)

Supplement to the use case list (UC-01 to UC-16). These cover the administrator functions in the spec (section 4.5) that had no use case. Sources: spec sections 3.1, 3.2, 3.7, 3.8, 3.9, 3.11 and 4.5.

## UC-17 Manage User Accounts

- **Primary actor:** Administrator
- **Goal:** Control who can use the system and what role each account has.
- **Preconditions:** The administrator is logged in with administrator access.
- **Main flow:**
  1. Administrator opens the user list and searches or filters by role, district or status.
  2. Administrator selects a user and chooses one action: assign or change role, activate, suspend, or reset access.
  3. System asks for confirmation for suspend or role change.
  4. System saves the change and writes it to the activity log (UC-22).
- **Alternative flows:**
  - A suspended user tries to log in: the system refuses access and shows an account-blocked message (see UC-02).
  - Administrator tries to remove their own administrator role: the system blocks the action.
- **Postconditions:** The account status or role is updated. The affected user gets access that matches the new role on their next login.

## UC-18 Manage Waste Categories

- **Primary actor:** Administrator
- **Goal:** Keep the list of waste categories that households can choose from accurate.
- **Preconditions:** The administrator is logged in.
- **Main flow:**
  1. Administrator opens the category list.
  2. Administrator adds a category, edits its name or description, or deactivates it.
  3. System validates that the name is unique among active categories.
  4. System saves the change.
- **Alternative flows:**
  - Category is already in use by open listings: the system does not delete it. It only deactivates it, so new listings cannot use it.
  - Duplicate name: the system rejects the entry and shows the existing category.
- **Postconditions:** New listings can only use active categories. Existing records keep their category.

## UC-19 Moderate Marketplace Records

- **Primary actors:** Administrator
- **Secondary actors:** Material Owner, Recycler / Buyer
- **Goal:** Keep marketplace listings and transactions accurate, and resolve disputes.
- **Preconditions:** The administrator is logged in. A listing or transaction exists.
- **Main flow:**
  1. Administrator opens the marketplace records list or a flagged transaction.
  2. Administrator reviews the listing, verification record, and purchase history.
  3. Administrator takes one action: hides a listing, restores a listing, or records a decision on a disputed transaction (see UC-14 alternative flow).
  4. System notifies the material owner and buyer (UC-21).
- **Alternative flows:**
  - Listing has a verified quantity that differs from the actual quantity: administrator sends it back for verification (UC-09) instead of hiding it.
- **Postconditions:** Hidden listings no longer appear in search (UC-11). The transaction status reflects the decision.

## UC-20 Configure System Settings

- **Primary actor:** Administrator
- **Goal:** Change operating settings without changing code.
- **Preconditions:** The administrator is logged in.
- **Main flow:**
  1. Administrator opens the settings page.
  2. Administrator edits a setting such as the service area, pickup time windows, or notification options.
  3. System validates the value (for example, a time window must end after it starts).
  4. System saves the setting and records the change in the activity log.
- **Alternative flows:**
  - Invalid value: the system keeps the previous setting and shows the validation error.
- **Postconditions:** New setting applies to all new requests and screens. Existing requests are not changed.

## UC-21 Manage Notifications

- **Primary actor:** Administrator
- **Goal:** Keep notifications working and check that important events are reaching users.
- **Preconditions:** The administrator is logged in.
- **Main flow:**
  1. Administrator opens the notification log.
  2. Administrator filters by type (request accepted, pickup scheduled, collection completed, verification, purchase request, transaction status).
  3. Administrator can resend a failed notification or turn off a notification type.
  4. System records each action.
- **Alternative flows:**
  - Notification send fails: the system marks it failed and lists it for resend.
- **Postconditions:** Failed notifications are resent or marked as handled.

## UC-22 Review System Activity Log

- **Primary actor:** Administrator
- **Goal:** Trace who changed what, for accountability and troubleshooting.
- **Preconditions:** The administrator is logged in.
- **Main flow:**
  1. Administrator opens the activity log.
  2. Administrator filters by user, action, date range, or record.
  3. Administrator opens an entry to see before and after values.
- **Alternative flows:**
  - No matching entries: the system shows an empty result, not an error.
- **Postconditions:** None. The log is read-only. Entries cannot be edited or deleted from the interface.

## Actor mapping

| Use case | Administrator | Other actors |
|---|---|---|
| UC-17 Manage User Accounts | Primary | All users (affected) |
| UC-18 Manage Waste Categories | Primary | Household (uses categories) |
| UC-19 Moderate Marketplace Records | Primary | Material Owner, Recycler / Buyer |
| UC-20 Configure System Settings | Primary | All users (affected) |
| UC-21 Manage Notifications | Primary | All users (receive notifications) |
| UC-22 Review System Activity Log | Primary | None |
