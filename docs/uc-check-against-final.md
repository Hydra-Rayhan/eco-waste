# Use Case Cross-Check: EcoWaste_Final.pdf vs. Use Case Document and Design

Compares the use cases in `EcoWaste_Final.pdf` (the use case diagram and its activity, sequence and class diagrams) with:

- the use case list in `usecase of EcoWaste.docx` (UC-01 to UC-16),
- the administrator supplement in `docs/admin-use-cases.md` (UC-17 to UC-22),
- the Figma mockups in `EcoWaste Redesign Mockups`.

Actors in the final PDF: Household, Waste Collector, Recycler, Municipal Officer, System Administrator, AI Service.

## 1. Use case mapping

| Final PDF use case | Actor(s) | Use case document | Figma design | Status |
|---|---|---|---|---|
| Register Account | All | UC-01 | Login screen only (no register screen) | Matches. Register screen not designed. |
| Login | All | UC-02 | Login screen | Matches |
| Logout | All | UC-03 | Sign-out button in header | Matches |
| Create Waste Listing | Household | UC-04 | Submit waste form | Matches |
| Submit Collection Request | Household | UC-05 | Submit waste form | Matches. Final PDF shows it as an extension of Create Waste Listing. |
| Review Collection Request | Collector | UC-06 | Pickup requests cards (Accept) | Matches |
| Pickup Schedule | Collector | UC-07 | "Start pickup" button only | **Design gap**: no schedule form |
| Record Collected Quantity | Collector | UC-08 | "Mark collected" button only | **Design gap**: no quantity entry |
| Verify Collected Material | Collector, Administrator | UC-09 | Not designed | **Design gap** |
| List Material for Marketplace | Collector, Administrator | UC-10 | Not designed | **Design gap** |
| AI Image Classification | AI Service, Household | Spec 5.1 only (no UC) | Photo upload only, no suggested category | **Missing UC and design gap** |
| AI buyer-seller recommendation | AI Service, Recycler | Spec 5.2 only (no UC) | Not designed | **Missing UC and design gap** |
| AI Forecast | AI Service, Municipal Officer | UC-16 | Not designed | **Design gap** |
| Order Waste | Recycler | UC-12 "Submit Purchase Request" | "Buy lot" button only | **Design gap**: no order form. Name differs. |
| Make Payment | Recycler | Not in docx | Not designed | **Conflict**: the spec says there is no real payment gateway (section 1 limitations). Confirm whether payment is in scope. |
| AI Chatbot | Household (and others) | Not in docx or spec | Not designed | **New in final PDF**. Not in spec. |
| Give Feedback | Household | Not in docx | Not designed | **New in final PDF**. Not in spec. |
| Generate Municipal Report | Municipal Officer | UC-15 | Overview dashboard (no report generation) | Partial |
| Get Notification | All | Spec 3.9, no UC | Not designed | Missing UC |

## 2. Administrator functions

The final PDF's System Administrator block covers four tasks: verify collected material, list material on the marketplace, confirm payments, and view feedback. Plus notifications. Decision: View Feedback goes to the municipal officer, not the administrator.

| Admin task (final PDF) | Use case document | Design |
|---|---|---|
| Verify collected material | UC-09 (shared with collector) | Not designed |
| List material for marketplace | UC-10 (shared with collector) | Not designed |
| Confirm payment | Not in docx (ties to Make Payment) | Not designed |
| View feedback (routed to municipal officer) | Not in docx (ties to Give Feedback) | Built as Collector feedback in the municipal screens |
| Manage users, categories, settings, activity log, notifications | UC-17 to UC-22 (supplement, not in final PDF) | Admin Users, Requests and Categories screens exist. Settings, activity log and notifications are not designed. |

## 3. Name and scope differences to resolve

1. **Payment (decided: simulated only):** Make Payment and admin Confirm Payment stay in scope as a simulated flow. No real payment gateway or money movement. The spec's "no real payment gateway" limitation already matches this. The Recycler order screen is labelled as a prototype. Update the spec wording to say "simulated payment" if you want it explicit.
2. **AI Chatbot and Give Feedback:** in the final PDF but not in the spec or use case document. Add them to the spec scope and to the use case list.
3. **Order Waste vs. Submit Purchase Request (UC-12):** same process with different names. Pick one name.
4. **Create Material Demand Request (UC-11):** the use case description in the docx is titled this way, but the list calls it "Search and Filter Marketplace Materials". The final PDF activity list has "Create Demand Request". Pick one name and one purpose.
5. **AI features:** the final PDF includes image classification, buyer-seller recommendation and forecast as use cases. The docx only lists forecast (UC-16), and the other two live only in spec section 5.
6. **Admin management (UC-17 to UC-22):** not in the final PDF. Either add them to the final PDF or keep them as an approved spec addition.

## 4. Suggested additions to the use case list

| Proposed ID | Use case | Actor | Source |
|---|---|---|---|
| UC-23 | Classify Waste Image (AI) | Household, AI Service | Final PDF, spec 5.1 |
| UC-24 | Get Buyer Recommendations (AI) | Recycler, AI Service | Final PDF, spec 5.2 |
| UC-25 | Make Payment | Recycler | Final PDF (confirm scope first) |
| UC-26 | Confirm Payment | Administrator | Final PDF (confirm scope first) |
| UC-27 | Give Feedback | Household, Recycler | Final PDF |
| UC-28 | View Feedback | Municipal Officer | Final PDF (actor corrected from administrator) |
| UC-29 | Chat with AI Assistant | All roles | Final PDF |
| UC-30 | Receive Notification | All roles | Spec 3.9 |
