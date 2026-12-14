# Using litmustest: a guide for people new to evals

This guide is for product managers, support leads, domain experts and anyone else who knows what a good answer from your AI looks like, but has never built an "eval". You do not need to write code to follow it. Where a step needs a terminal command, the guide says so, and you can ask a developer or Claude to run it for you.

Every screenshot comes from the sample project that ships with litmustest: an AI support agent that answers billing questions. Your own project will have different names and numbers, but the screens are the same.

**Contents**

1. [What litmustest is for](#1-what-litmustest-is-for)
2. [Five words you will see everywhere](#2-five-words-you-will-see-everywhere)
3. [Getting set up](#3-getting-set-up)
4. [Finding your way around](#4-finding-your-way-around)
5. [Home: what should I do next?](#5-home-what-should-i-do-next)
6. [Teach, step 1: read and label conversations](#6-teach-step-1-read-and-label-conversations)
7. [Teach, steps 2 and 3: name what goes wrong](#7-teach-steps-2-and-3-name-what-goes-wrong)
8. [Teach, step 4: decide whether to trust a judge](#8-teach-step-4-decide-whether-to-trust-a-judge)
9. [Ship: is this change safe?](#9-ship-is-this-change-safe)
10. [Cover: what isn't tested yet?](#10-cover-what-isnt-tested-yet)
11. [Runs and trials: look at the evidence](#11-runs-and-trials-look-at-the-evidence)
12. [Saving your work: Pending changes](#12-saving-your-work-pending-changes)
13. [Help while you work](#13-help-while-you-work)
14. [How to read the numbers](#14-how-to-read-the-numbers)
15. [What only you can do, and what Claude does](#15-what-only-you-can-do-and-what-claude-does)
16. [Glossary](#16-glossary)

---

## 1. What litmustest is for

Your AI product gets changed all the time: a new prompt, a new model, a new tool. Each change can fix one thing and quietly break another. An **eval** is a set of tests that checks the AI's answers, so you find out what broke before your customers do.

litmustest helps a team build those tests and keep them honest. The work goes in a loop:

1. **Read** real conversations your AI had, and mark each one good or bad, with a note on what went wrong.
2. **Name** the problems that keep coming up ("refunded when it shouldn't have", "too chirpy with an angry customer").
3. **Turn** each problem into a test that can run by itself, thousands of times.
4. **Check** every change against those tests, and hold a change back if it makes things worse.

You lead steps 1 and 2: they need someone who knows what good looks like. Claude and the developers on your team do most of steps 3 and 4. litmustest shows everyone the same picture.

Three rules make the numbers trustworthy:

- **People decide.** Claude can suggest a change, but nothing is saved until a person approves it.
- **Labels come from people.** Only a person marks a conversation good or bad. Claude never does.
- **A judge has to earn trust.** When Claude grades answers (a "judge"), its grades only count once it has agreed with your labels at least 90% of the time.

## 2. Five words you will see everywhere

| Word | In plain English |
| --- | --- |
| **Conversation** (or trace) | One real exchange between a customer and your AI, including every tool it used. |
| **Label** | Your verdict on one conversation: Pass, Fail or Skip, plus a short note. |
| **Failure mode** | A named, recurring problem, such as `missed_refund` or `tone_mismatch`. |
| **Task** | One test: a customer message, what a good outcome looks like, and the checks that decide pass or fail. |
| **Judge** | Claude, given one failure mode to look for, grading the AI's replies. |

There is a longer [glossary](#16-glossary) at the end.

## 3. Getting set up

Someone comfortable with a terminal does this once per project. It takes about ten minutes.

1. Install litmustest: `npm install -g @concertedlabs/litmustest`
2. In the project folder, create the eval files: `litmustest init`
3. Bring in a file of real conversations (one per line, in JSONL format): `litmustest ingest path/to/conversations.jsonl`. litmustest groups similar conversations and picks a review batch for you.
4. Open the dashboard: `litmustest serve`, then open **http://127.0.0.1:4242** in your browser.

If your team uses Claude Code, you can skip the commands: install the litmustest plugin and ask Claude "help me set up evals". It runs the same steps and tells you what it did.

A brand-new project opens on this screen. It lists the four steps, in order:

![The first-run screen: four numbered steps, starting with bringing in conversations and labelling 20 of them](user-guide/first-run.png)

The dashboard runs on your own computer. It reads and writes plain files in your project's `evals/` folder, and those files are kept in git. That is how your team sees every change you make, and how any change can be undone.

## 4. Finding your way around

The sidebar on the left is the same on every screen:

- **Home**: the one page to start from. The number is how many things need attention.
- **Ship**: is the latest change safe to release? Shows **Hold** in red or **Safe** in green.
- **Teach**: where you label conversations and define what "good" means. Shows how many conversations are waiting for you.
- **Cover**: what your tests don't check yet.
- **Runs and trials** (under Library): every test run, down to each conversation.
- **Settings**: how strict the release checks are, and display preferences.
- **Search or jump to** (press ⌘K, or Ctrl K on Windows): find any page, test, failure mode or judge by name.

When you have unsaved work, a **pending change** box appears at the bottom of the sidebar. See [Saving your work](#12-saving-your-work-pending-changes).

## 5. Home: what should I do next?

![Home: a verdict at the top, the release checks on the right, and a ranked Up next list below](user-guide/home.png)

Home answers two questions.

**Is the latest change safe?** The headline at the top is the verdict. Here it is **Hold: Don't merge yet**, followed by a plain-English reason. "No AI wrote this" means the sentence is generated straight from the numbers, not written by a model.

On the right, each **gate** is one release rule, such as "regression tests must pass 95% of the time". The bar shows:

- the measured pass rate (the black tick),
- the range the true rate probably sits in (the blue band),
- the minimum the gate requires (the red dashed line).

If the tick is left of the dashed line, the gate fails and the change is held.

**What should I do next?** The **Up next** list is ranked, most urgent first:

- red dots block a release;
- orange dots make the numbers less reliable;
- hollow dots improve your tests.

Each row says which space it belongs to (Ship, Teach or Cover) and has one button that takes you straight to the fix. If you only have ten minutes, work down this list from the top.

## 6. Teach, step 1: read and label conversations

This is the most valuable thing you can do, and only a person can do it. Click **Teach**, or **Start labeling** on Home.

![The labelling screen: one conversation in the middle, a list of failure modes so far on the right, and the batch grid below](user-guide/label.png)

Across the top, four boxes show the Teach steps and how far along each one is. The middle of the screen shows one conversation, exactly as it happened: the customer's message, every tool the AI called (with what it sent and what came back), and the AI's reply.

**To label a conversation:**

1. Read the whole conversation, including the tool calls. The problems that matter are often in what the AI *did*, not just what it said.
2. Click **Pass** if you would be happy for a customer to receive this reply. Click **Fail** if not. Click **Skip** if you can't tell.
3. If it failed, write a short note: **the first thing that looks wrong, in your own words**. Don't worry about using the right terms. "Told them no refund without checking the policy" is a perfect note.
4. If one of the failure modes fits, click it. Dashed ones are suggestions based on your note; click to confirm.
5. Click **Save and next**.

![Choosing Fail, writing a note in your own words and saving](user-guide/label-verdict.png)

**Shortcuts:** `j` and `k` move between conversations, `p` and `f` mark Pass and Fail, `n` jumps to the note, and Enter saves.

**How many to label:** start with 20. That is usually enough to see the main problems. The **Batch** grid on the right turns green as you go. **Coverage by cluster** shows whether you have read conversations from every topic, not just the first few.

**Found a conversation that should become a test?** Click **Turn into a task**. litmustest drafts a test from it, which a developer can then finish.

## 7. Teach, steps 2 and 3: name what goes wrong

Once you have notes, group them. Notes that describe the same problem become one **failure mode**.

![Group notes: notes on the left, failure modes on the right, and a form to create a new one](user-guide/group.png)

There are two ways to do this:

- **Claude proposes.** If your team has set up a model key, Claude reads every note and suggests groups. You accept or reject each one.
- **By hand.** Tick the notes that describe the same problem, then either add them to an existing failure mode or create a new one. A new one needs:
  - a short name in `lower_case_with_underscores`;
  - a sentence starting "Fail when…";
  - a severity: how bad it is when it happens.

Your notes are never changed. Each one is just linked to the failure mode as an example.

The **Failure modes** step shows them all, with how often each one broke in the latest run and how it is checked:

![Failure modes: a table of each named problem with its fail count, severity and the kind of check that covers it](user-guide/modes.png)

Click any row to edit its definition, severity and owner. The **Grader** column tells you what checks for it:

- **Code check:** a small program checks it, with no judgement involved.
- **Judge · trusted:** Claude checks it, and has earned trust.
- **Judge · stale:** Claude checks it, but its instructions changed since it was last tested, so its verdicts don't count for now.
- **Needs 60 labels:** nothing checks it yet. To build a judge for it, you first need to label about 60 conversations for this problem.

## 8. Teach, step 4: decide whether to trust a judge

Some problems, like tone, can't be checked by a simple program. For those, Claude acts as a **judge**: it is given one failure mode, reads each reply, writes its reasoning, then says Pass, Fail or Unknown.

A judge is only as good as its agreement with you. So before its verdicts count, it is tested against conversations you labelled.

![Trust judges: one judge trusted, one stale, and the failure modes that have no judge yet](user-guide/judges.png)

For each judge you can see two scores, on a practice set ("dev") and on a test set held back for the final exam ("test"):

- **TPR (true positive rate):** of the replies *you* failed, how many the judge also failed. Low means it misses real problems.
- **TNR (true negative rate):** of the replies *you* passed, how many the judge also passed. Low means it raises false alarms.

A judge becomes **Trusted** when both are at least 90% on the test set. The test set runs **only once** for each version of the judge, so nobody can keep tweaking it until it happens to pass.

Click a judge to see the details:

![One judge: its four steps from writing the prompt to trusted, its instructions, and a grid of where it agreed and disagreed with people](user-guide/judge.png)

The four boxes across the middle are the judge's journey: write its instructions, reach 90/90 on the practice set, pass the test set once, trusted.

The grid on the right compares its verdicts with yours:

- green squares are agreements;
- red squares are disagreements.

Click **Run on dev set** to re-check it after its instructions change. Editing the instructions or switching the model marks the judge **stale** until it is tested again. That is on purpose: a changed judge is a new judge.

## 9. Ship: is this change safe?

Every time the tests run, litmustest records a **run**. Ship compares the latest run (the candidate) with the one before (the baseline), and tells you whether the change can go out.

![Ship: the verdict, a table of each suite's pass rate with its range and gate, and the change from the baseline](user-guide/ship.png)

Pick the two runs to compare at the top right. Each row of the table is a **suite**, a group of tests with one purpose:

- **Regression:** things that already work and must keep working. Should stay near 100%.
- **Capability:** things the AI can't do well yet. A hill to climb, and "report only", so it never blocks a release.
- **Quality:** checked by trusted judges, such as tone.

The **Change** column says whether a difference is **real** or just **noise**. AI answers vary from run to run, so a small drop can happen by chance. litmustest only calls a change real when it is bigger than that wobble.

Scroll down to **What changed** to see which tests flipped:

![What changed: tasks that broke, each with a row of dots for its five tries in the old and new run, and the selected task's checks on the right](user-guide/ship-flips.png)

Each test is tried five times, because AI answers vary. Each dot is one try:

- **green:** passed;
- **red:** failed;
- **hollow:** something went wrong with the test machinery itself, so it isn't counted.

Click a row to see which check failed and why.

**Decide who's right.** When a test fails only because a judge said so, a person should look. Click **Decide who's right** (or **Decide 4 replies** on Home):

![Decide: the conversation, the judge's verdict and reasoning, your team's rule, and four buttons](user-guide/decide.png)

Read the customer message and the reply, then the judge's reasoning and your team's rule. Choose one (or press 1–4):

1. **The judge is right.** The AI needs fixing, and the release stays held.
2. **The reply is fine.** The judge was too strict. Your answer becomes a label that helps re-test the judge.
3. **Can't tell.** Saved as Skip; it counts neither way.
4. **It's an intended change.** You changed this behaviour on purpose. This explains the change, but it does not override a failed gate.

When you are satisfied, **Post to PR** adds the summary to the pull request on GitHub, so reviewers see the same verdict. **Copy as PR comment** copies it instead.

## 10. Cover: what isn't tested yet?

Tests only protect you from problems they check for. Cover shows the gaps.

![Cover: three high-severity failure modes that have no check you can trust, each with a button to fix it](user-guide/cover.png)

The top of the page lists the most serious gaps first: failure modes marked high severity that have no check you can trust. Each one has a button for the next step:

- **New judge** when there's no check at all;
- **Re-check judge** when the judge has gone stale.

Further down are maps of how much of your product the tests reach: which tools are used, which risks are covered, and how closely the tests match real traffic. "Covered" means a check would run, not that it catches every possible bug.

The **Tasks and suites** tab lists every test:

![Tasks and suites: one card per suite with its pass rate, broken and flaky counts, and the list of tasks below](user-guide/tasks.png)

Two labels to watch for:

- **Flaky:** a test that passes some tries and fails others. It may need a clearer rule.
- **Likely broken:** fails every try, even though its model answer passes. Usually the test itself is wrong, not the AI. Fix the test before trusting it.

When a capability test has passed every try for three runs in a row, litmustest suggests **graduating** it to regression: it now works, so it must keep working.

## 11. Runs and trials: look at the evidence

**Runs and trials** keeps the history of every run.

![Run history: a chart of the regression pass rate over runs, with the gate as a dashed line, and a table of runs](user-guide/runs.png)

The chart shows each suite's pass rate over time:

- the line is the pass rate;
- the blue band is its likely range;
- the dashed line is the gate.

Tick two runs to compare them on Ship, or click a run to see every test in it:

![Every trial in one run: tasks sorted from worst to best, each with its pass rate and five dots](user-guide/trials.png)

Click any test to read one try in full:

![One trial: what the test checks, what happened, what it means, how to make it pass, and the runner's suggestion of who to blame](user-guide/trial.png)

Each trial page explains the failure in plain words:

- what the test checks;
- what happened;
- what that means;
- how to make it pass.

At the bottom, litmustest suggests where the blame lies: the AI, the grader, the test itself, or the infrastructure. You **Confirm** or **Override** it. **Ask Claude to explain** has Claude read the conversation and write a short explanation. That is advice only; it never changes a verdict.

Runs are started by a developer, by Claude, or automatically on every pull request (the command is `litmustest run`).

## 12. Saving your work: Pending changes

Nothing you do in the dashboard is final until someone saves it to git. Every label, edit and decision lands in **Pending changes** first. Open it from the box at the bottom of the sidebar.

![Pending changes: one changed file shown as a diff, with buttons to commit, open a pull request or discard](user-guide/pending.png)

You see each changed file and exactly what changed in it. Lines starting with `+` were added. Then:

1. Optionally type a short message describing what you did ("Labelled 20 billing conversations").
2. Click **Commit**. This saves your changes on their own branch, so they don't touch anyone else's work.
3. Click **Open PR** to ask a teammate to review and merge them.

**Discard** throws away changes you don't want. If git and branches are new to you, ask a developer to walk through your first commit with you; after that it's two clicks.

## 13. Help while you work

**Explain this page.** Every screen has an **Explain this page** button at the top right. It opens a panel that explains each number on the page in plain words, using the page's own figures:

![The Explain panel open beside Home, explaining the gate, the corrected rate and the confidence interval](user-guide/explain.png)

Underlined words anywhere in the dashboard are glossary terms: click one to see what it means. The **Plain language** switch (in the panel and in Settings) prints the explanation under each number all the time.

**Search.** Press ⌘K (or Ctrl K) and type part of a name to jump to any test, failure mode, judge or page:

![Search: typing "refund" finds matching tasks, failure modes and judges](user-guide/search.png)

**Settings** holds the release rules (the gates) and your display preferences, including a dark theme. Changing a gate changes what blocks a release, so agree on it with your team first.

![Settings: the plain-language switch, the theme, and the minimum pass rate for each suite](user-guide/settings.png)

## 14. How to read the numbers

**"85.1% (could be 78–92%)."** Your tests are a sample of everything customers might ask, and AI answers vary. So a single number is never exact. The range is where the true rate probably sits. A narrow range means you can be confident; a wide one means you need more tests or more tries.

**"Noise" versus "real".** If a pass rate moves from 60% to 62%, that may just be chance. litmustest compares the two runs test by test and only calls a change real when it is bigger than the chance wobble. Don't celebrate or panic over noise.

**Strict pass versus weighted.** A test passes strictly only if *every* check passes. The weighted score gives partial credit. The release rules use strict pass, so one serious failure can't be hidden by doing well elsewhere.

**Five dots, not one.** Each test runs five times. A test that passes 5 of 5 is reliable. One that passes 3 of 5 is flaky: a customer has a real chance of getting the bad version.

**Corrected for judge mistakes.** No judge is perfect. Because litmustest knows how often each judge disagrees with people, it adjusts the pass rate for those known mistakes, and widens the range to match.

**Hollow dots and "infra errors".** Sometimes a test can't run at all: a timeout, a network failure. Those tries are left out of the score and reported separately, so a flaky server doesn't make your AI look worse than it is.

## 15. What only you can do, and what Claude does

| Only a person | Claude can help |
| --- | --- |
| Read conversations and label them Pass or Fail | Group your notes into failure modes (you accept each one) |
| Decide whether a judge or the AI is right | Draft a judge's instructions, or a code check |
| Approve and commit every change | Explain why a test failed |
| Set the release rules | Draft new tests from conversations you picked |
| Decide what "good" means for your product | Run the tests and summarise the result |

In Claude Code, the litmustest plugin gives Claude these skills. A good first message is "help me get started with evals": Claude looks at where your project is and suggests the one next step. Everything it changes lands in Pending changes, for you to review.

## 16. Glossary

| Term | Meaning |
| --- | --- |
| **Baseline / candidate** | The older run and the newer run being compared on Ship. |
| **Calibration** | Testing a judge against people's labels to measure how often it agrees. |
| **Capability suite** | Tests for things the AI can't do well yet. Report only: never blocks a release. |
| **Check** | One pass/fail rule inside a test, such as "verified the customer's identity first". |
| **Code check** | A check done by a small program, with no judgement involved. |
| **Commit** | Saving changes to git, the shared history of the project. |
| **Conversation / trace** | One real exchange between a customer and the AI, with every tool call. |
| **Dev set / test set** | Labelled conversations used to practise a judge (dev) and to examine it once (test). |
| **Failure mode** | A named, recurring problem, with a "Fail when…" definition and a severity. |
| **Flaky** | A test that passes some tries and fails others. |
| **Flip** | A test that changed between runs: broke, got fixed, or became flaky. |
| **Gate** | A release rule, such as "regression must pass at least 95%". A failed gate holds the change. |
| **Graduate** | Moving a capability test that now always passes into the regression suite. |
| **Infra error** | A try that couldn't run because of the machinery, not the AI. Not counted. |
| **Judge** | Claude grading replies for one failure mode. Counts only once trusted. |
| **Label** | A person's Pass, Fail or Skip on one conversation, with a note. |
| **Likely broken** | A test that fails every try while its model answer passes: the test probably needs fixing. |
| **Pending changes** | Edits made in the dashboard that are not saved to git yet. |
| **Pull request (PR)** | A request for a teammate to review changes before they are merged. |
| **Quality suite** | Tests graded by trusted judges, such as tone. |
| **Range** | Where the true pass rate probably sits, given the noise. |
| **Reference solution** | The model answer for a test. It must pass all of the test's checks. |
| **Regression suite** | Tests for things that already work and must keep working. |
| **Run** | One full pass of the tests against one version of the AI. |
| **Severity** | How bad a failure mode is when it happens: low, medium or high. |
| **Stale** | A judge whose instructions or model changed since it was tested. Its verdicts don't count until it is re-tested. |
| **Suite** | A group of tests with one purpose: regression, capability or quality. |
| **Task** | One test: a customer message, checks, and a reference solution. |
| **TPR / TNR** | How often a judge catches the failures people found (TPR), and passes the replies people passed (TNR). Both must reach 90% for trust. |
| **Trial** | One try of one test. Each test runs five trials by default. |
| **Trusted** | A judge that reached 90% TPR and TNR on its test set. Its verdicts count. |
