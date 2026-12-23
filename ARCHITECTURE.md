# How Twiggy orders work

```mermaid
flowchart LR
  Web[Genie browser] -->|POST chat + SSE| Agent[Guarded Genie orchestrator]
  Agent <-->|Constrained function calls| Model[Qwen3 local CPU runtime]
  Agent -->|SDK client over HTTP| MCP[Stateless MCP server]
  External[External assistant] -->|Bearer /mcp| MCP
  MCP --> Commerce
  Web -->|Cart and profile API| Commerce
  Commerce --> Catalog[Read-only JSON indexes]
  Commerce --> DB[(SQLite)]
  DB -->|Status stream| Web
```

## Ownership and consistency

One Node process hosts Express, the official MCP SDK and the commerce functions. Every HTTP request resolves a random 256-bit bearer token by its SHA-256 digest in SQLite. Sessions expire in seven days. Passwords use asynchronous scrypt with independent random salts. The profile, cart quantities, current preview and order history form one JSON aggregate per user. The client never supplies an owner ID. Guest accounts are fresh eval users and have no login credentials.

Each commerce operation loads a private copy, validates the typed input, applies domain rules, validates the output and writes a single SQLite row on success. The synchronous read-through-write section contains no await. Failed edits are discarded. This is safe within the single service process. For multiple writers, use a database transaction with row locking or a version check, normalized orders, shared chat state and shared rate limits. Deploy one replica with a writable volume. The current model rewrites history on every change and suits a demo-sized workload.

## Catalogue and guardrails

The server indexes all seed dishes by dish and restaurant ID. It discards descriptions when loading restaurants. Only typed fields reach the planner. There is no path from a catalogue string to a tool selection or an approval. The server checks city and the dataset's is_open flag. Cross-city fulfilment and multi-restaurant carts are unsupported.

Diet and declared allergens are checked in search, menu, add, preview and placement. Vegetarian excludes egg and meat, Jain also requires the Jain flag, eggetarian allows egg and vegetarian, and nonveg permits all three. Request-level filters can narrow the profile. Only listed allergens can be checked. The seed has no cross-contact or ingredient verification. This demo cannot establish medical safety.

Travel minutes equal the ceiling of great-circle distance in km times 60 divided by 25 km/h. The destination defaults to the selected city centre. Enter coordinates for a more precise destination. Street text is a delivery label and is not geocoded. Cart ETA uses the longest prep time, assuming parallel cooking. Prices use whole INR without fees. The profile budget guides ranking and produces an over-budget warning. An explicit chat price limit filters the whole requested quantity. The amount threshold for extra approval is independent of the default budget.

## Why the server owns confirmation

A model's conversational memory cannot enforce expiry, ownership, concurrency or single use. Preview creates a random UUID bound to the authenticated user's current cart snapshot including price and address. It expires after five minutes. A new preview supersedes it. Edits invalidate it and changing a profile clears the cart. Placement rechecks availability, dietary eligibility and the complete snapshot. Above ₹2,000, the first placement attempt rotates the ID and returns a second challenge without creating an order. Success consumes the ticket, stores the order and empties the cart together.

Genie only sends an approval on an explicit affirmative turn after the preview. Other clients must display the preview and collect consent themselves. Possession of a valid ID proves the preview happened. It cannot prove a human saw an external client's UI.

## Ask or act

Genie uses the quantized Qwen3-0.6B model via node-llama-cpp on the same host. No request is sent to a model provider. A single cached CPU context processes one generation at a time. Five outstanding generations are allowed, with a 45-second generation timeout. The context is 1,024 tokens, batch size 16 and the first request loads weights. Each completion receives its own prompt. Server state keeps each user's prior clarification, cart and pending quantity separate.

The first generation chooses a tool and arguments using a grammar constructed for the turn. The app retrieves possible dish names and cuisine terms from the seed and constrains permissible quantities using the message, excluding prices and minutes. The grammar limits how the model may express a tool call. It does not grant permission to execute it. The application validates the decoded arguments with Zod, applies explicit limits, and uses MCP to fetch eligible results. If the model asks to search and finds matches, the next generation chooses add_to_cart with a dish ID drawn from up to ten compatible results. No restaurant descriptions, bearer credentials or preview tickets enter the model prompt.

The commerce server remains authoritative for every caller. An explicit affirmative reply to a pending preview is the only route from Genie to placement. Declining, clearing and cancelling are handled by explicit commands. A proposed substitute requires approval to add it, followed by separate checkout approval. The app formats all summaries from MCP results. Invalid model output stops the turn. There is no rule-only planner fallback. The demo limits chat traffic to 240 turns per process per hour.

The compact model can misinterpret free-form wording and unsupported foods. Text matching for stated constraints and option retrieval is limited, especially for complex negation. Persist diet and allergens in the profile. Only the structured seed labels can be enforced.

The agent emits tool names and arguments while executing and streams the resulting text in chunks. Pending dialogue is in memory per session and is lost on restart. Carts and orders persist. “My usual” uses the latest non-cancelled single-item order when it is the most recent order. Free-form paraphrases, complex negation, arbitrary group meals and unsupported dishes can require rephrasing.

## Simulation and operations

Status is derived from persisted creation time at 15-second intervals. It progresses through PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED. Cancellation is terminal and allowed before dispatch. An authenticated SSE connection checks the latest order once per second and pushes changes. The browser reconnects after five minutes. Simulated time is accelerated independently of delivery estimates.

For production use, add verified addresses, stock and fulfilment providers, opt-in data retention, expiry cleanup for guest data and chat state, stronger abuse controls for public token issuance, account recovery and secure browser session storage. The demo stores its bearer token in local storage. Use synthetic profiles only.
