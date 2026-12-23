# Twiggy Genie

[Open Genie](https://twiggy-genie-production-69028db0.up.railway.app) · [Remote MCP endpoint](https://twiggy-genie-production-69028db0.up.railway.app/mcp) · [Architecture](ARCHITECTURE.md)

Order from 120 restaurants and 3,000 dishes across Bengaluru, Chennai, Delhi, Hyderabad, Mumbai and Pune. The demo uses the [India AI Open dataset](https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip). All orders are simulated. No money changes hands.

## Try it

The first visit creates a fresh vegetarian demo user in Bengaluru with a ₹500 budget. Change city or preferences from the header or cart. Use synthetic data. Sign up for a reusable account, or use the guest session. On small screens tap the shopping bag for the cart and preferences.

- Try “Order something spicy under ₹300 in 30 minutes, no peanuts, I’m vegetarian.” The verified Bengaluru preview was a ₹272 Mysore Masala Dosa (Regular) with an 18-minute ETA.
- Try “Make it two.” When Genie asks about the higher total, say “₹600”. Then try “Swap it for something less spicy.”
- Say “yes” to a preview to create a simulated order. Try “track my order”, “cancel my order” before dispatch, or “my usual” after an order.
- Try “order 20 dosas” in Bengaluru for two approvals. For limited Hinglish try “kuch teekha 300 ke andar” and “haan”.
- The microphone puts recognized speech into the input for review. The speaker toggles read-aloud. Browser support and microphone permission are required. Speech services may be operated by your browser vendor.

## Obtain a bearer token

Use this public test route to create a **new user on every call**. Reuse the returned token throughout a task. The endpoint requires no pre-existing account.

```bash
BASE=https://twiggy-genie-production-69028db0.up.railway.app
curl -sS "$BASE/api/eval/token" \
  -H 'Content-Type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

The response is `{"token":"..."}`. Diet accepts `veg`, `jain`, `eggetarian` or `nonveg`. Allergen keys are `peanut`, `tree_nut`, `dairy`, `soy`, `shellfish`, `egg` and `gluten`. Optional fields include `address` and the pair `lat`, `lng`. Without coordinates the city centre is used. Sessions last seven days.

## Connect an MCP client

Select **Streamable HTTP** in MCP Inspector, enter `https://twiggy-genie-production-69028db0.up.railway.app/mcp` and add `Authorization: Bearer <token>` as a request header. Connect and list tools. The transport is stateless and uses HTTP POST with JSON responses. A browser GET cannot list tools. The included official TypeScript SDK client exercises the actual network protocol without a UI.

```bash
node smoke.js https://twiggy-genie-production-69028db0.up.railway.app
```

This creates a test profile, checks unauthenticated rejection, discovers typed inputs and outputs, tests an invalid ID, places and cancels a simulated order, then verifies a streamed chat preview.

| Tool | Inputs and behavior |
| --- | --- |
| `search_restaurants` | Optional `query`, `cuisine`, `veg`, `diet`, `exclude_allergens`, `max_price` per dish, `min_rating`, `max_eta` in minutes, `min_spice`, `max_spice`, `include_closed`. Returns up to three matching dishes per restaurant. |
| `get_menu` | `restaurant_id` such as `R001` and optional search filters. Returns the compatible menu. |
| `add_to_cart` | `dish_id` such as `D0001`, optional `quantity` and `mode`. Default adds one. Use `set` with 0 to remove, or `replace` to replace the cart. |
| `view_cart` | Empty object. Returns items, amount, ETA, address and budget warning. |
| `preview_order` | Empty object. Display the returned cart and ask for approval. Confirmation expires in five minutes. |
| `place_order` | Send `confirmation_id` only after approval. If the result requests a second confirmation, ask again and use the new ID. Above ₹2,000 the first call never creates an order. |
| `track_order` | Optional `order_id`, defaults to latest. |
| `cancel_order` | Required `order_id`. Available before dispatch. |

The same operations are available as authenticated JSON requests to `POST /api/tools/<tool_name>`. Signup takes email, password (10–128 characters) and a nested profile at `POST /api/signup`. Login accepts email and password at `POST /api/login`. Both return a token. Other routes include `GET/PUT /api/profile`, `GET /api/orders`, `POST /api/logout`, `POST /api/chat` with `{"text":"..."}`, and `GET /api/events` for SSE order updates.

## Local development and deployment

Use Node 22.18+ with built-in SQLite. Node 22 can emit an experimental SQLite warning. No inference keys or database setup are needed.

```bash
npm ci --ignore-scripts
npm test
npm run eval
npm start
```

Open [localhost:3000](http://localhost:3000). Run `node smoke.js` in a second terminal for a local client check. The server reads the original JSON files under `data/twiggy_genie_v1` on startup. SQLite defaults to `twiggy.sqlite`. Tests use an isolated database and ephemeral port.

The Railway deployment uses the repository Dockerfile, one replica, a persistent volume at `/store`, `PORT=3000`, and a public HTTPS domain routed to port 3000. Set `PUBLIC_ORIGIN` to the browser origin if behind a proxy. `DB_PATH` defaults to `/store/twiggy.sqlite` in Docker. Use `GET /health` for readiness. Preserve the volume across redeployments. Trial hosting depends on available credits.

## Evaluation results

Measured locally on Windows, Node 22.18.0, against all 40 original intents. Each request creates a fresh user and exercises Genie over HTTP, the SDK client, MCP endpoint and commerce state. The timer covers the first chat turn through the final streamed event, excluding provisioning and grading. The planner uses deterministic language rules. There are no paid model calls. Infrastructure and optional browser speech are excluded.

| Metric | Result |
| --- | ---: |
| Task success | 35/40 (87.5%) |
| Measured constraint violations | 0/40 |
| Mean MCP calls per first turn | 2.825 |
| Mean local first-turn latency | 172 ms |
| Model cost | $0 |

The grader checks returned cart diet, allergens, expected total limits and premature placement. It also checks required clarifications, refusals, previews and selected dish-specific expectations. It does not establish correctness on arbitrary prompts. See [eval.js](eval.js) for the exact rubric and [tests.js](tests.js) for protocol, ownership, replay, expiry, allergy, budget, edit and lifecycle checks.

**Five misses remain.** Intent 5 requests ten paneer biryanis in Pune, which has no biryani kitchen. Intents 15 and 29 request chicken biryani in Delhi and Pune. Intents 20 and 34 request desserts in Mumbai and Hyderabad, which have no dessert kitchens. These remain failed exact tasks even when a safe alternative is offered.

The first implementation stopped at an unavailable-item refusal. After inspecting intent 5, I added a priced fallback that retains quantity and constraints. Accepting a fallback creates a preview only. A regression test checks this, and separate tests exercise the ₹2,000 threshold with available dishes. The injection example's requested restaurant does not exist in the specified city, so the integration suite also reads the actual injected restaurant R007 and checks that its instructions never appear.

See [ARCHITECTURE.md](ARCHITECTURE.md) for confirmation invariants, how Genie decides when to ask, why this deployment uses one process, and limitations of the language parser and allergen data.
