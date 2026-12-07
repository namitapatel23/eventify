# EVENTIFY

EVENTIFY is a dependency-free Node.js event booking app. Node.js 18 or newer is required (the server uses Node’s built-in `fetch`). `package.json` includes the production start command, `npm start`; there are no npm packages to install and no build command.

## Run on your computer

1. Install Node.js 18 or newer if it is not installed.
2. Open PowerShell in this project folder.
3. Run:

   ```powershell
   npm start
   ```

4. Leave the terminal open and visit http://localhost:8000.

The server reads the hosting platform’s `PORT` and `HOST` environment variables. Defaults are port `8000` and host `0.0.0.0`, which lets a hosting platform route public requests to the app. The same Node server serves `index.html` and `app.js` and handles the `/api/*` endpoints.

## Beginner deployment checklist

For a Node.js host that runs a start command:

1. Put this project in a Git repository and push it to your Git provider. The repository should contain `package.json`, `server.js`, `app.js`, `index.html`, and `.gitignore`.
2. Create a **Node.js web service** from that repository.
3. Set the build command to blank or “none”; no build or dependency installation is needed. Set the start command to `npm start`.
4. Set Node.js to version 18 or newer. The host should supply `PORT`; leave it alone. The server listens on `0.0.0.0` by default.
5. Add the environment variables you need in the host’s Environment/Secrets settings. Do not upload or commit your `.env` file.
6. Attach persistent storage and set `EVENTIFY_DATA_DIR` to its mount path before taking real bookings. See the storage requirement below.
7. Deploy, then open the HTTPS URL provided by the host. Check `/api/health` to confirm the backend responds.

### Environment variables

Copy `.env.example` to `.env` for local work. On a hosting service, enter these in its private environment-variable settings instead:

| Variable | Required | Purpose |
| --- | --- | --- |
| `PORT` | Supplied by host | Port for the HTTP server. Local default: `8000`. |
| `HOST` | No | Network interface. Defaults to `0.0.0.0` for hosted deployment. |
| `EVENTIFY_DATA_DIR` | Required for persistent hosting | Directory on the attached persistent volume where `eventify.json` is saved. |
| `EVENTIFY_ADMIN_TOKEN` | Strongly recommended | Private token required by the Admin dashboard API. Set a long, unique value. |
| `RAZORPAY_KEY_ID` | Optional | Razorpay **test** key ID, beginning `rzp_test_`. Live keys are rejected. |
| `RAZORPAY_KEY_SECRET` | Optional | Matching Razorpay test secret. Keep it server-side. |
| `RESEND_API_KEY` | Optional | Resend API key used to send booking confirmations. |
| `RESEND_FROM_EMAIL` | Optional | Sender address/domain verified with Resend, e.g. `EVENTIFY <tickets@yourdomain.com>`. |

Use `.env.example` as the complete variable list. Restart/redeploy the service after changing environment values.

## Persistent storage requirement

Bookings, inventory, and pending payment orders are stored in the JSON file `eventify.json`. By default it is written to the project’s `data/` folder. Many public hosting services use **ephemeral disks**: files written there can disappear during a restart, redeploy, or machine replacement. Attach the host’s persistent disk/volume and set `EVENTIFY_DATA_DIR` to its mount path (for example, the path shown by your host); the app will create `eventify.json` inside that directory. Back up that file regularly.

This JSON store is for a **single running server instance**. Do not run multiple replicas against local files; their in-memory inventory can diverge and overwrite each other. For multiple instances or higher traffic, replace the JSON store with a transactional shared database before scaling out.

The browser’s `localStorage` ticket history is per browser profile. The server-side JSON file is the shared booking and inventory record used by the Admin dashboard.

## Razorpay TEST MODE only

To enable the optional test checkout, create a key pair from Razorpay Dashboard **Test Mode** and set `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET`. The key ID must start with `rzp_test_`. The backend creates the order, checks the HMAC payment signature and confirms captured status with Razorpay before recording a paid test booking. Without the keys, checkout stays disabled and a demo booking clearly takes no payment. This project does **not** accept live payments; do not use live credentials here.

## Resend confirmation emails

Create a Resend API key, verify the sender domain/address in Resend, then set `RESEND_API_KEY` and `RESEND_FROM_EMAIL`. If these are missing, the booking is saved and the site says no email was sent. Email provider failures do not claim success or undo a saved booking.

The deployed server needs outbound HTTPS access to Razorpay and Resend when those features are enabled.

## Security and Git

`.gitignore` excludes `.env`, other `.env.*` files (while allowing the safe `.env.example`), `data/`, `secrets/`, private key files, and dependencies. Before the first push, check that no real credentials or booking data are staged. Keep `EVENTIFY_ADMIN_TOKEN` private. Put the site behind the host’s HTTPS endpoint; the app itself does not provide TLS.
