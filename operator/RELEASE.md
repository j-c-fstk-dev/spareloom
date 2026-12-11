Download the amd64 Debian package and open it with your package installer. Kali, Debian and Ubuntu users can also install it from Downloads:

    sudo apt install ./spareloom-operator_0.1.0_amd64.deb

Start Ollama locally and install at least one chat model. Apply migration 004_operator_model.sql to the existing pilot database. Stop any running command-line worker. Open Spareloom Operator from your application menu, choose a model and sign in with the registered operator account. The app loads public project settings from https://spareloom.netlify.app/config.json. It keeps credentials in process memory for the session. Operator activity shows timings and outcomes. Use Go offline before closing the window.

This pilot supports one registered operator and one active machine. A desktop session takes the place of the command-line worker. Verify the package with SHA256SUMS. The bundled Python worker is included; Ollama and its models are installed separately.
