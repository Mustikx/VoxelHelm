# Using MineServer Toolkit

## Start and stop a server

1. Install the Java version required by your Minecraft server. Set `JAVA_HOME` to that Java installation before starting Toolkit if the system has multiple Java versions.
2. Open a folder containing a trusted server JAR. In **Console**, select the JAR and choose **Start**.
3. Read the Minecraft EULA and make your own decision when the server prompts you. Wait for the server to report it is ready before sending commands. Use **Stop** and wait for the status to change before closing Toolkit.

## Measure and diagnose

- In **Performance**, choose **Measure with spark** on a managed server with spark available. The panel displays one-minute TPS, median MSPT and 95th-percentile MSPT.
- Use **Server doctor** to analyze `logs/latest.log` or an existing crash report. The findings show the lines that triggered them.
- Review suggested performance changes or distance repairs before applying them. Stop the server first. Toolkit records approved changes in **Configuration**, where you can roll back changes when the current file and recorded backup still match.
- **Compatibility** evaluates available metadata. Inspect warnings and confirm loader behavior before changing a mod set.

## Back up and restore

Stop every process using the server files, including processes started outside Toolkit. Choose a new destination outside the server folder. To restore, choose a completed backup as the source and an unused folder as the destination.

An automatic schedule runs while Toolkit is open with the corresponding server selected. Enable it only for a server launched exclusively by Toolkit. It waits for the managed process to stop. Wait for a verified copy to appear before relying on it. An incomplete staging folder can remain after interruption. Store backups where only authorized people can read them.

## Connect to a remote server

Install Windows OpenSSH Client. Verify the server's SSH host key independently and add it to a trusted `known_hosts` file. Use an account with the least privileges necessary. Toolkit accepts an existing key or agent and an optional trusted host file.

Use **Remote servers** to list an absolute SFTP directory or transfer a file. Downloads require a new local filename. Uploads land in a uniquely named remote subfolder. Service actions require a Linux systemd unit and suitable permissions for that unit. The Windows client was verified against a local SSH/SFTP test server. Service responses in that test were simulated.

## Ask a local model

Start Ollama on `127.0.0.1:11434` and install a local model. In **Server doctor**, enable the assistant for the session, enter the model name and submit a short description or a reviewed excerpt. Toolkit masks common secrets. Remove private information before submitting and review the model's advice before acting.
