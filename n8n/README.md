# Sixtenet Mediator Referrals — n8n Workflow Setup Guide

These three exportable workflow JSON files run on your Oracle Cloud n8n instance (`https://n8n.kostiv-mea.com`) alongside the existing `sixtenet-campaign` bulk-messaging workflow without modifying it.

## 1. Required n8n Environment Variables

Ensure these environment variables are available in your n8n container (`$env.*`):

| Variable | Value / Description |
| :--- | :--- |
| `N8N_WEBHOOK_SECRET` | Same shared secret already configured in Next.js (`X-Webhook-Secret`) |
| `SUPABASE_URL` | `https://zajprlwljejzxsklkqzu.supabase.co` |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase `service_role` key (required for `SECURITY DEFINER` RPCs) |
| `EVOLUTION_API_URL` | `https://api-wa.kostiv-mea.com` |
| `EVOLUTION_API_KEY` | Evolution API global key (used only for best-effort `@lid` lookup) |

> **Note:** If your n8n instance blocks `$env.*` access (`N8N_BLOCK_ENV_ACCESS_IN_NODE=true`), replace `$env.SUPABASE_SERVICE_ROLE_KEY` and `$env.EVOLUTION_API_KEY` in the HTTP Request nodes with n8n **Header Auth** credentials.

## 2. Import Order & Activation Steps

1. **Import Workflow C first:**
   - In n8n UI → **Workflows** → **Add Workflow** → **Import from File** → select `workflows/01-sixtenet-referral-attribution.json`.
   - Click **Save** and note its assigned Workflow ID (or leave it saved so it appears in the sub-workflow selector).
2. **Import & link Workflow B:**
   - Import `workflows/02-sixtenet-wa-group-join-listener.json`.
   - Open node **B11: Execute Workflow C (Referral Attribution)** and select **Sixtenet - Referral Attribution (Sub-Workflow)** (replacing `REPLACE_WITH_WORKFLOW_C_ID`).
   - Click **Save** and toggle **Active = ON**.
   - Verify the **Production Webhook URL** on node **B1** is:
     `https://n8n.kostiv-mea.com/webhook/sixtenet-group-join`
3. **Import & activate Workflow D (Housekeeping):**
   - Import `workflows/03-sixtenet-expire-stale-qr-scans.json`.
   - Click **Save** and toggle **Active = ON** (runs every 5 minutes).

## 3. Connect Vercel / Next.js Environment Variables (After Activating Workflow B)

Once Workflow B is **Active**, set these two environment variables in Vercel (Production):

1. `QR_PUBLIC_BASE_URL=https://brokerassistant.sixtenet.com`
2. `N8N_GROUP_JOIN_WEBHOOK_URL=https://n8n.kostiv-mea.com/webhook/sixtenet-group-join`

Redeploy the Next.js app. Then open `/referrals` in the Broker Portal, save your target WhatsApp group invite link (`https://chat.whatsapp.com/...`), and the platform will automatically register the isolated Evolution API webhook (`GROUP_PARTICIPANTS_UPDATE`, `CONNECTION_UPDATE` only) on your tenant's WhatsApp instance.

## 4. WhatsApp Group Checklist (Important)

- Connect a WhatsApp number that is a **Group Admin** of a **Standard WhatsApp Group** (not a Community Announcement channel).
- Set **Approve New Participants = OFF** in the WhatsApp group settings so customers joining via QR trigger an immediate `add` event within the 5-minute correlation window.
