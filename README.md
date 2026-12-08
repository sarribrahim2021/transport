# transport

## Deploy on Render

The Render Blueprint is in `render.yaml` at the repository root. Create a Blueprint in Render from this GitHub repository and provide `BOOTSTRAP_ADMIN_EMAIL` when prompted. Render generates `BOOTSTRAP_ADMIN_PASSWORD`; set or rotate it in the service environment before using the admin account.

The service uses a persistent disk for account, booking, and driver-verification data. The disk and the paid web-service plan may incur charges. Automatic deployment is enabled for pushes to the connected branch.
