# Demo and design discussion

All data is synthetic. Say so at the start.

## 90-second walkthrough
Start both batches beforehand if the run itself is not part of the demo.

| Time | Show | Say |
|---|---|---|
| 0:00 | Sign in as operator. Overview | Two systems hold the same orders: PostgreSQL is the reference, MongoDB the warehouse feed |
| 0:10 | Runs, start `demo-healthy` | Thirteen results from eight checks, all passed |
| 0:20 | Start `demo-affected` | 10,000 rows against 9,975. That is 25 fewer rows but 30 missing orders, because 5 duplicates hide part of the loss |
| 0:40 | Missing orders, then Amount mismatches | Exact ids, and 12 mismatches among 9,965 comparable orders. Duplicated ids are left out rather than guessed |
| 0:55 | Open the incident, acknowledge, propose a diagnostic | The label says who proposed it. With AI off it reads "Deterministic, no AI" |
| 1:05 | Approve, then execute | Nothing runs without approval. The page shows the statements that were executed, with values bound separately |
| 1:20 | Resolve with a note, then Audit | Each step is recorded with who and when. The public viewer sees the steps but not the people |

For the public viewer, prepare the history as an operator first; viewers cannot start runs.

## Questions worth preparing
**Why one canonical record format?** The databases disagree on types, not only on values. Converting each source once means a rule is written once and tested without a database. Nothing is coerced: a floating-point amount is an error, not a rounded integer.

**Why PostgreSQL as the queue instead of Redis?** The run and its audit event commit in one transaction, so there is no second system to keep in step. The cost is polling, and a ceiling on throughput that this workload does not approach.

**How does fencing work?** A worker claims a run with a random token and a lease. Results are written only if the token still matches, in one transaction. A worker that pauses and comes back late finds a different token and publishes nothing. Tests kill and freeze real processes to show this.

**Why cap reads at 100,000 rows?** The comparison is in memory. Reading one row more than the cap proves that the batch is too large, and the result is INCONCLUSIVE instead of a confident answer about part of the data.

**What may the AI do?** Pick one of six fixed diagnostics for one incident and explain why. It receives counts, never records, credentials or operator text. The server checks ids, evidence, figures and wording, and an operator approves. It never writes a query, so there is no generated SQL to secure. The checks cannot prove that a sentence is true, so the text stays labelled as a proposal.

**What is not verified?** The live AI provider, an Oracle connector (none exists), any public deployment, a passing CI run on GitHub, and behaviour under concurrent load.
