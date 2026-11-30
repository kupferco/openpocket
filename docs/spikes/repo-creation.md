# Spike: creating a repo for a user (T14)

**Status: designed and tested against a mocked GitHub only. The live check is a manual step (below); paste the result here.**

## Question
Which GitHub permission lets the OpenPocket App create a repo from the starter template for a personal account?

## What the code does
`POST /repos/{template}/generate` (`GithubApp.generateFromTemplate`) with the **user-to-server token** (never an installation token:
installation tokens cannot create repos in a personal account). Body: `owner` (the signed-in user's login), `name`, `private: true`.
`template` is `STARTER_TEMPLATE` (no default; set it to the published starter repo, which must be marked "Template repository" and be readable by the user).

Then, so the App can see the new repo: if the user's installation covers **selected** repositories, `PUT /user/installations/{id}/repositories/{repo_id}`
(user token) adds it; an **all repositories** installation already covers it. Then the repo goes through the normal "choose a project" path
(project row + setup PR).

## Permissions tested (mocked) and the answers the code handles
| GitHub answer | Meaning | OpenPocket does |
|---|---|---|
| 201 | Created | Add access, create the project |
| 404 / 403 | The token may not create here, or the template is not usable | **Fallback (Q1):** show "Use this template on GitHub" (`https://github.com/<template>/generate`), then the install page, then the chooser |
| 422 | Name taken | "A repo with that name already exists" |
| 401 | Sign-in expired | Sign in again |

The manifest asks for **Administration: Read & write** (repository permission) as the documented candidate. GitHub documents that the template
generate endpoint needs the user's token to have repo-creation rights for the owner; whether the App's *Administration* permission is what
authorises it for a user-to-server token on a personal account is **not verified**. That is why the fallback exists and is tested.

## Manual verification (owner)
1. With a scratch personal GitHub account that has the App installed (all repositories), sign in to OpenPocket (multi mode) and use **Create a new repo for me**.
2. Record here: did it create the repo (201) or fall back (403/404)? With the installation on *selected* repositories, was the repo added?
3. If it only falls back, the permission is not enough; keep the fallback and consider dropping Administration from the manifest.

Result: _not yet verified live_.

## Roles
Only an org **owner or admin** may create a repo (plan 434 5.1); contributors and viewers get "Only an owner or admin of the organisation can create a repo."
The repo becomes a project of the user's org.
