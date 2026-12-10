// The plan card's answers. The card sends them, the extension returns them as
// the result of the waiting plan call, and an approval also restores the policy
// that preceded Plan. One owner, so the two sides cannot drift apart.
export const PLAN_APPROVED = 'Approved'
export const PLAN_REJECTED = 'Rejected'
