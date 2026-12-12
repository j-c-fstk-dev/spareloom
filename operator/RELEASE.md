Spareloom Operator 0.2.0 connects an invited Linux machine to the multi-node pilot. Download the amd64 Debian package and open it with your package installer, or run:

    sudo apt install ./spareloom-operator_0.2.0_amd64.deb

Existing operators should finish active work, go offline, close the old app, and upgrade. The project administrator applies migration 006_network_pilot.sql before connecting the new client. The previous single-node protocol is retired. Start Ollama locally, install a chat model, open Spareloom Operator, enter the registered operator account and choose one model. The exact model digest is advertised automatically. Start one agent per Linux installation and user. Create a distinct machine ID for cloned machines.

The desktop loads public settings from https://spareloom.netlify.app/config.json. No router setup is required. The operator processes readable messages. Use public or fictional prompts. Activity shows request times and simulated earnings. Credits have no monetary value. Go offline drains active work before closing the worker. Verify the downloaded package against SHA256SUMS.
