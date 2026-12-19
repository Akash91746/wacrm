# Routing WhatsApp leads with If/Else

Choose **Automations → Add step → Condition (If/Else)**. Use **Add condition** to combine up to ten rules. **All** requires every rule to pass. **Any** requires one. Put another If/Else inside a branch for more complex choices.

## Route a qualified lead who asked about pricing

1. Start with **New Message Received**.
2. Choose **Pipeline & stage**, **All current deals for this contact**, your sales pipeline, **Qualified** and **Open**. The pipeline, stage, status and amount in one rule must belong to the same deal.
3. Add **Message content** and enter `pricing`. This checks the message that started the run, or the response that resumed it after an interactive wait.
4. Select **Match all conditions (AND)**. Add the sales action in **Yes**. Leave **No** empty if no action is needed.

For deal triggers, the default deal source uses the triggering deal at the time of the event. Choose current deals to recheck after a delay. Separate pipeline rules can match different deals.

## Check the WhatsApp reply window

Choose **WhatsApp reply window → Window is open** immediately before sending a free-form message. Put the free-form message in **Yes** and an approved template in **No**. Place this check after any timed **Wait** so it uses the latest customer activity.

The window closes exactly 24 hours after the last incoming WhatsApp message. **Window is closed** includes contacts who have never messaged. Choose **Customer has never messaged** to identify those contacts separately. **Window expires within** accepts 1–24 whole hours and matches only open windows with that much time or less remaining.

## Follow up after silence

Send a WhatsApp message, add a timed **Wait**, then choose **WhatsApp reply → No reply**. Put the reminder in **Yes**. Use **Replied** to route leads who responded.

The check starts at this run’s first successful WhatsApp send. Later sends do not reset it. A quoted reply counts only if it refers to a successful send from this run. WhatsApp does not identify the intended workflow for unquoted messages, so a new unquoted incoming message can count for multiple overlapping runs. Before any successful send, both reply status checks return false.

Text, type and button checks use the latest qualifying reply. Text comparisons ignore case and trim outer whitespace. **Text does not contain** requires nonempty text. Button and list IDs match exactly, including case.

For buttons and lists, **Wait for reply** expires after 24 hours without running either branch. Use a timed **Wait** for reminders.

Existing rules retain their original source. Choose **This workflow** in the old source picker to switch. Runs already waiting when the feature is installed have no record of earlier sends. Start a new run to use the new rule from the first message.
