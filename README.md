# n8n-nodes-deployseal

DeploySeal nodes for [n8n](https://n8n.io). DeploySeal is where a team tests a website release and signs it off. With these nodes a workflow can file an issue in a review, read issues and reviews, and start when something happens in a review.

The package has two nodes and one credential:

- **DeploySeal**: actions on issues and reviews.
- **DeploySeal Trigger**: starts a workflow on a DeploySeal event.
- **DeploySeal API**: the credential both nodes use.

## Install

In n8n, open **Settings**, then **Community nodes**, and press **Install**. Enter `n8n-nodes-deployseal`, tick the box to say you understand the risks of installing unverified code, and press **Install**. The nodes then appear when you search for DeploySeal in the nodes panel.

On a self-hosted n8n that installs packages from the command line instead, run `npm install n8n-nodes-deployseal` in `~/.n8n/nodes` and restart n8n.

See n8n's [community nodes installation guide](https://docs.n8n.io/integrations/community-nodes/installation/) for more.

## Credentials

You need an Owner or Admin in DeploySeal to create the key.

1. In DeploySeal, go to **Settings**, **Integrations**, **API keys** and press **Create key**. Name it `n8n` and tick **read**, **write** and **webhooks**. The scopes are separate: write does not include read. The key starts with `ds_live_` and is shown once.
2. In n8n, add a **DeploySeal API** credential and paste the key into **API Key**.
3. Leave **Base URL** as `https://api.deployseal.com` unless you were given another address for a test or self-hosted copy of DeploySeal.

Saving the credential tests it with `GET /api/v1/me`. The key is sent as `Authorization: Bearer <key>`.

| Scope | Needed for |
|---|---|
| read | Issue: Get, Get Many. Review: Find by Name, Get Many. The review list. |
| write | Issue: Create |
| webhooks | DeploySeal Trigger |

## The DeploySeal node

### Issue

- **Create**: files an issue in a review. Pick the review from the list, or give its ID. Title, severity (Critical, High, Medium, Low, Trivial) and type (Bug, UX Feedback, Content Error, Performance Issue, Accessibility Issue, Other) are needed; a description and the page URL are optional. An issue filed this way is handled like one filed in the dashboard: it gets the next number in the review, is announced to webhooks and chat channels, and goes to a connected tracker. The reporter is recorded as the API key. Returns `id` and `seqNumber`.
- **Get**: one issue by its ID, with its status history and comments. With **Simplify** on (the default) it returns the ten most used fields.
- **Get Many**: the issues of a review, most severe first, optionally only one status or one severity. **Return All**, or up to **Limit**.

### Review

- **Find by Name**: the reviews whose name contains some text, ignoring capitals, optionally only one status (Draft, Active, Paused, Closed). If nothing matches, the node returns no items; turn on the node setting **Always Output Data** if the workflow should carry on anyway.
- **Get Many**: every review, newest first, optionally only one status.

The **Review** field in the Issue operations lists your reviews by name. A review that is not active shows its status in brackets.

In DeploySeal's API a review is called a campaign, so the fields that come back are named `campaignId` and `campaignName`.

## The DeploySeal Trigger node

Pick one or more events. When the workflow is published (activated), the node subscribes this workflow's address in DeploySeal; the endpoint shows in **Settings**, **Integrations**, **Outbound Webhooks**, labelled as made through the API and named `n8n:` and the workflow's name. When the workflow is unpublished, the node removes it again. While you listen for a test event in the editor, n8n subscribes the test address in the same way and removes it afterwards.

| Event | Starts the workflow when | Fields besides `id`, `eventType`, `occurredAt` |
|---|---|---|
| Issue Created | an issue is filed in a review, by a tester, from the dashboard or through the API | issueId, campaignId, title, severity, type, status, pageUrl |
| Issue Status Changed | an issue moves to a new working status, such as Acknowledged, In progress or Fixed | issueId, campaignId, title, oldStatus, newStatus, reason |
| Issue Closed | an issue is closed, closed without a fix, or closed as a duplicate | issueId, campaignId, title, oldStatus, newStatus, reason |
| Review Launched | a review is launched and testers can start | campaignId, name, status |
| Report Sealed | every required signer has signed, or been waived, on one version of the record | campaignId, name, siteId, siteName, sealState, signedCount, waivedCount, requiredCount, gate, readinessLevel, sealedVersion, signedBy, decision |
| Tester Completed | a tester finishes every required task of a review | campaignId, campaignName, campaignTesterId, testerName, verdict, issuesReported |

DeploySeal sends each event as `{ id, eventType, occurredAt, data }`. The node hands it on one level flatter: `id`, `eventType` and `occurredAt`, then every field of `data`. A retried delivery has the same `id`, so use it to drop repeats if a workflow must run once per event.

**Signatures.** DeploySeal signs every delivery with HMAC-SHA256 over the raw body, using the endpoint's signing secret, and sends it as `X-DeploySeal-Signature: sha256=<hex>`. The node keeps the secret it got when it subscribed and checks every delivery in constant time. A delivery without a matching signature gets `401` and the workflow does not run. The trigger never runs unsigned: if subscribing returns no secret, it removes the endpoint again and publishing fails.

**What n8n needs.** DeploySeal subscribes and delivers only to public `https` addresses and never follows a redirect, so the trigger works only on an n8n that DeploySeal can reach over the internet. Set n8n's `WEBHOOK_URL` if n8n sits behind a proxy.

## Example workflow: issues from a support desk

When a support ticket is tagged as a website problem, file it as an issue in the current release review, then post the issue number back.

1. Your help desk's trigger node (for example, a new ticket with the tag `website`).
2. **DeploySeal**, Review, **Find by Name**: Name Contains `checkout release`, filter Status Active.
3. **DeploySeal**, Issue, **Create**: Review **By ID** `{{ $json.id }}`, Title `{{ $('Help desk').item.json.subject }}`, Severity High, Type Bug, Page URL from the ticket.
4. Your help desk's node to add a comment: `Logged as issue {{ $json.seqNumber }} in DeploySeal.`

And the other way round: **DeploySeal Trigger** on Issue Closed, then a node that tells the customer the problem is fixed.

Do not let a workflow that files issues start from Issue Created in the same organisation: each issue it files would start it again.

## Compatibility

Built with `@n8n/node-cli` 0.58.8 and tested on n8n 2.49.8. It uses n8n's nodes API version 1 and needs Node.js 22 or later to build.

## Resources

- [DeploySeal API reference](https://deployseal.com/docs/api)
- [DeploySeal webhooks](https://deployseal.com/docs/webhooks)
- [n8n community nodes](https://docs.n8n.io/integrations/#community-nodes)

## For maintainers

### Develop

```bash
npm install
npm run lint       # n8n-node lint
npm run build      # n8n-node build, to dist/
npm test           # unit tests, no network
npm run dev        # n8n with these nodes loaded, at http://localhost:5678
npm run test:e2e   # the Docker run below
```

On Windows, `npm install` can fail building `isolated-vm`, which comes with `n8n-workflow` (a peer dependency used only for types and tests). `npm install --ignore-scripts` works for lint, build and tests.

### The Docker run

`npm run test:e2e` (or `node test/e2e/run.mjs`, with `--keep` to leave it running) packs the package, installs the packed copy into the official n8n image under `~/.n8n/nodes/node_modules`, as the Community nodes screen does, and starts it beside `test/stub/server.js`, a small stand-in for the DeploySeal API that answers with the shapes of the real controllers. It then drives n8n through its REST API and checks that:

1. n8n loads both nodes and the credential;
2. the credential test passes against the stub and fails with a wrong key;
3. a workflow runs Find by Name, Create and Get against the stub;
4. publishing a workflow with the trigger subscribes it;
5. a signed delivery starts the workflow, and a badly signed one gets 401 and does not;
6. unpublishing it unsubscribes.

n8n is on host port 5679 and the stub's control routes on `127.0.0.1:5680`. The containers are `deployseal-n8n-app` and `deployseal-n8n-stub` on the network `deployseal-n8n-net`; the script removes them at the end. The compose file is `test/e2e/docker-compose.yml`.

`node test/e2e/run.mjs --real`, with `DS_SEED` set to the path of a seed file (base URLs, the network, an API key with read, write and webhooks scopes, and a launched review), runs the same kind of checks against a real DeploySeal API that is already running, with no stub: it starts only `deployseal-n8n-app` on that API's Docker network and removes it at the end. It checks the credential, the review list, Create (every type and severity the node offers), Get and Get Many, subscribing and unsubscribing, and the error messages with and without Continue On Fail. The real API takes only public HTTPS webhook addresses, so n8n's `WEBHOOK_URL` is set to `https://n8n.example.org/` and no delivery arrives; signed deliveries are proven by the stub run.

### n8n rules this package follows, and where each comes from

| Rule | Source |
|---|---|
| Use the `n8n-node` tool (`@n8n/node-cli`) to scaffold, lint and build; `lint`, `build`, `dev` and `release` scripts call it | [Verification guidelines](https://docs.n8n.io/integrations/creating-nodes/build/reference/verification-guidelines/), [n8n-nodes-starter README](https://github.com/n8n-io/n8n-nodes-starter) |
| Package name starts with `n8n-nodes-`; keyword `n8n-community-node-package`; nodes and credentials listed in the `n8n` block of `package.json` | [Submit community nodes](https://docs.n8n.io/integrations/community-nodes/build-community-nodes/) |
| `n8n` block with `n8nNodesApiVersion: 1` and `strict: true`; `n8n-workflow` as a peer dependency; `files: ["dist"]`; the starter's `tsconfig.json`, `eslint.config.mjs` and `.prettierrc.js` | [n8n-nodes-starter package.json and config files](https://github.com/n8n-io/n8n-nodes-starter) |
| No runtime dependencies (only Node's own `crypto`, for the signature check) | [Verification guidelines](https://docs.n8n.io/integrations/creating-nodes/build/reference/verification-guidelines/), [Submit community nodes](https://docs.n8n.io/integrations/community-nodes/build-community-nodes/) |
| MIT licence; README with install, credentials, operations and an example | [Verification guidelines](https://docs.n8n.io/integrations/creating-nodes/build/reference/verification-guidelines/) |
| No environment variables and no file access in node code; everything comes from parameters and the credential | [Verification guidelines](https://docs.n8n.io/integrations/creating-nodes/build/reference/verification-guidelines/) |
| English only in the interface and the docs | [Verification guidelines](https://docs.n8n.io/integrations/creating-nodes/build/reference/verification-guidelines/) |
| One service per package; the trigger is programmatic | [Verification guidelines](https://docs.n8n.io/integrations/creating-nodes/build/reference/verification-guidelines/) |
| Published from GitHub Actions with an npm provenance statement (`id-token: write`, `npm run release`), `@n8n/node-cli` 0.23.0 or later; trusted publishing names the file `publish.yml` | [Submit community nodes](https://docs.n8n.io/integrations/community-nodes/build-community-nodes/), [starter publish.yml](https://github.com/n8n-io/n8n-nodes-starter/blob/master/.github/workflows/publish.yml) |
| API key is a password field | [UX guidelines](https://docs.n8n.io/integrations/creating-nodes/build/reference/ux-guidelines/) |
| Title Case for names and labels, sentence case for actions and descriptions; actions without articles ("Create issue in review"); Get, Get Many and Create wording; "Get Many" for lists; Return All and Limit | [UX guidelines](https://docs.n8n.io/integrations/creating-nodes/build/reference/ux-guidelines/) |
| Resource locator, defaulting to From List, for picking a review | [UX guidelines](https://docs.n8n.io/integrations/creating-nodes/build/reference/ux-guidelines/) |
| A Simplify switch where the response has more than ten fields (Issue, Get) | [UX guidelines](https://docs.n8n.io/integrations/creating-nodes/build/reference/ux-guidelines/) |
| Placeholders start with "e.g."; boolean descriptions start with "Whether" | [UX guidelines](https://docs.n8n.io/integrations/creating-nodes/build/reference/ux-guidelines/) |
| The service's own words, not the API's: "review", never "campaign" | [UX guidelines, terminology](https://docs.n8n.io/integrations/creating-nodes/build/reference/ux-guidelines/) |
| `NodeApiError` for API failures, `NodeOperationError` for configuration, `continueOnFail()` support, `pairedItem` on every output item | [starter .agents/nodes-programmatic.md](https://github.com/n8n-io/n8n-nodes-starter/blob/master/.agents/nodes-programmatic.md), enforced by `n8n-node lint` |
| After publishing, check with `npx @n8n/scan-community-package n8n-nodes-deployseal` | [Verification guidelines](https://docs.n8n.io/integrations/creating-nodes/build/reference/verification-guidelines/) |

Read on 29 November 2026.

### Release

1. Update `CHANGELOG.md` and the `version` in `package.json`, commit, then tag `vX.Y.Z` and push the tag. `.github/workflows/publish.yml` lints, builds, tests and publishes with provenance. Its header explains the one-time npm setup.
2. Run `npx @n8n/scan-community-package n8n-nodes-deployseal` against the published version.
3. To be verified, submit the package in the [n8n Creator Portal](https://creators.n8n.io/nodes).

## Licence

[MIT](LICENSE.md), copyright Digidan (Pty) Ltd.
