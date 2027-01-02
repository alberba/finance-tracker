# Labels

These 12 labels are the whole vocabulary for issues and PRs. Don't create others.

## Issues

Every issue has exactly one type. Every open issue also has exactly one state; replace the old one
when it changes. A closed issue keeps the state it had.

| Axis     | Label               | Meaning                                                |
| -------- | ------------------- | ------------------------------------------------------ |
| Type     | `bug`               | Something does not work as it should                   |
| Type     | `feature`           | New capability or improvement for whoever uses the app |
| Type     | `task`              | Technical, operations or research work                 |
| State    | `needs-triage`      | Not evaluated yet                                      |
| State    | `needs-info`        | Waiting on the reporter for a specific fact            |
| State    | `ready-for-agent`   | Fully specified, an agent can start without asking     |
| State    | `ready-for-human`   | A person has to do it                                  |
| Priority | `P1`                | Next to be done                                        |
| Priority | `P2`                | Important, can wait                                    |
| Origin   | `source:web-report` | Sent from the app, which sets it                       |
| UI       | `ui-change`         | Changes what is seen in the interface                  |

Priority is optional. An issue that will not be done has no label: close it with
`gh issue close <number> --reason "not planned"`. Close a duplicate with
`--duplicate-of <number>`.

The **Triage issue** workflow (`.github/workflows/enrich-web-issue.yml`) evaluates issues opened
without a decided state and sets these labels. What stays in `needs-triage` needs a decision from the
maintainer. **Issue labels** fails every Monday if an open issue breaks these rules.

## PRs

Only `ui-change`, when the PR changes what is seen, and `dependencies`, which Dependabot sets. The
type is in the title (`feat:`, `fix:`…).
