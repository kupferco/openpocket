# Spike: assigning work to the Copilot cloud agent (T20, extended in T21)

Verified against GitHub's docs on 21 Nov 2026 ("Use the Copilot cloud agent via the API"). Live confirmation with a Copilot-enabled
account is a manual step (bottom of this page).

## Token
The assignment API **only supports user-to-server tokens** (PAT, OAuth app token or GitHub App user-to-server token). **Installation
(server-to-server) tokens are not supported.** OpenPocket therefore uses the signed-in user's token from T11, refreshed when it is
within a minute of expiry (`userToken`). Comments that talk to Copilot (`@copilot ...`, T21) also need a user token.

## Header
Every GraphQL call: `GraphQL-Features: coding_agent_model_selection`. (An older preview name, `issues_copilot_assignment_api_support`,
appears in earlier material; the current docs name the header above, which is what the code sends.)

## 1. Is Copilot assignable on the repo?
```graphql
query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    id
    suggestedActors(capabilities: [CAN_BE_ASSIGNED], first: 100) {
      nodes { login __typename ... on Bot { id } ... on User { id } }
    }
  }
}
```
Copilot is enabled when a node has `login: "copilot-swe-agent"`; its `id` is the bot id, `repository.id` is the repo id. Missing node = "Copilot not enabled".

## 2. Create the issue and assign it
OpenPocket creates the issue over REST (`POST /repos/{owner}/{repo}/issues`, label `openpocket`, body = brief + `<!-- openpocket-task:<id> -->`),
then assigns it with `updateIssue`:
```graphql
mutation($issue: ID!, $bot: ID!, $repo: ID!, $base: String!, $instructions: String!) {
  updateIssue(input: { id: $issue, assigneeIds: [$bot],
    agentAssignment: { targetRepositoryId: $repo, baseRef: $base, customInstructions: $instructions } }) {
    issue { id assignees(first: 10) { nodes { login } } }
  }
}
```
`createIssue`, `replaceActorsForAssignable` and `addAssigneesToAssignable` take the same `agentAssignment` input
(`targetRepositoryId`, `baseRef`, `customInstructions`, `customAgent`, `model`). Fine-grained token permissions: metadata read; actions,
contents, issues, pull requests read/write.

## Open question: "Approve and run workflows"
Whether a PR from the agent needs a manual **Approve and run workflows** click depends on the repo setting for Copilot PRs. **Not verified live.**
That is why T23 makes the Vercel build the check (no Actions run, no tap) and offers Actions tests only as an opt-in.

## Manual verification (owner)
With a GitHub test account that has Copilot enabled and the OpenPocket App installed on a throwaway repo: start a Copilot task, confirm the
issue is assigned and a draft PR appears, and note whether workflows on that PR wait for approval. Paste the result here.
