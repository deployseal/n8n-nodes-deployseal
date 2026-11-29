# Changelog

## 1.0.0

The first version.

- DeploySeal API credential: an API key, sent as a Bearer token, and a base URL. Testing the credential calls `GET /api/v1/me`.
- DeploySeal node. Issue: Create, Get, Get Many. Review: Find by Name, Get Many. Reviews can be picked from a list wherever a review is needed.
- DeploySeal Trigger node for Issue Created, Issue Status Changed, Issue Closed, Review Launched, Report Sealed and Tester Completed. It subscribes when the workflow is published and unsubscribes when it is unpublished, and it turns away any delivery whose signature does not match.
