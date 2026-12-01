---
name: [COMMAND]
description: Use when the user runs /[COMMAND] (optionally followed by what to card), or says "card it", "card that", "card the work", or asks which model suits a card. Turns the work under discussion into cards on the Kanban board, then answers with the model each card suits and a command that starts it in a fresh session. Cards only; it never starts the work.
---

# [COMMAND]

Carding is the whole job. "Card it" is not a go to build. Whichever session the user starts for a card does the work, often a cheaper model than the one that wrote the card.

## What to card

| The user says | Card |
| --- | --- |
| `/[COMMAND]`, "card it", "card that" | the work proposed in the reply just before the prompt |
| `/[COMMAND] <text>`, "card <text>" | what the text names |
| "card 2", "card your recommendation for 3" | those numbered items from the reply they point at |
| "what model for <card id>" | no new card; skip to choosing a model for that card |

One card per deliverable. A reply that proposed three separate jobs gets three cards. Split a job that spans several machines or more than about a dozen steps before carding it.

## Before writing a card: check the claim

A card's Goal makes a promise ("clears these warnings", "fixes the timeout"). Check that the proposed change touches the thing it promises to fix before writing it down. A remediation card needs the breakdown: which packages, which files, which machines. A code card needs the place in the code. When the check can't be done cheaply, write the card anyway and say in its Background which claim is unchecked. Never state an unchecked effect as fact, on the card or in the reply.

## Writing the card

Load the `kanban-cli` skill and follow it. All board work goes through the `kanban` command.

1. Find the board: `kanban search "<topic>"` to catch an existing card, then `kanban projects list`. Update an existing card for this work in place of making a second one. If no project fits, ask the user for a slug and a name, then `kanban projects create <slug> <name>`.
2. Create each card in To Do with a short goal-led title and a plain-text description of three parts, one per line: `Goal:`, `Acceptance:`, `Background:`. Whoever does the work adds an `Implementation:` line when it's done.
3. Write the Acceptance as the checklist a session with no memory of this conversation could work down: what to change, and how to prove it against something that ran.
4. Write the Background for that same stranger: paths, branch and commit, what was checked today and how, and whose decision the work rests on. Attribute a decision to the user only when they made it.
5. Put the hazards in the Acceptance as rules, because the worker won't know them: a step that needs the user's yes (a deploy, a restart of something they use, anything sent outside the machine), a machine that can't take the load, a file that must not be touched.
6. Leave every card in To Do. Don't move it and don't begin it.

## Choosing the model

Pick the cheapest model from this table that will finish without handing the problem back to the user.

| Model | The card looks like |
| --- | --- |
| `[MODEL_SMALL]` | The checklist is spelled out, a precedent exists, the design choices are made, and "stop and report" is an acceptable outcome if something breaks. Most cards. |
| `[MODEL_LARGE]` | The worker has to make judgment calls the card can't make for it: an upgrade across unknown changes, a choice among alternatives with trade-offs, a failure that needs diagnosis, a change where a wrong guess is costly. |

Give one reason per card, tied to that card's contents, in a single line. When the choice is close, name the cheaper model and say what would justify moving up.

## Collisions and order

Before answering, compare the new cards with each other and with the cards already In Progress (`kanban board <slug>`). Two cards that edit the same files or restart the same service shouldn't go out together. Say which order to start them in and why, one line per conflict.

## The reply

Keep it short, laid out as below, with nothing after it:

1. One line saying what was carded, then one line per card: its id, title and board.
2. If a claim on a card is unchecked, one line saying which.
3. The model for each card with its one-line reason.
4. A code block of commands, one per card, in the order to start them. Each opens a fresh session in the project folder:

```
claude --model [MODEL_SMALL] "Work card demo-12. Run: kanban cards show demo demo-12. Move it to In Progress first, do what its Acceptance says, and move it to Done only after the Acceptance has been checked against something that ran."
```

5. Any ordering note from the collision check.

For "what model for <card id>", reply with items 3 to 5 only.
