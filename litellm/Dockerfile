# Use the provided base image
FROM docker.litellm.ai/berriai/litellm:main-stable

# Set the working directory to /app
WORKDIR /app

# Keep a requirements file in the build context for project-level dependency tracking.
COPY requirements.txt .

# Copy the configuration file into the container at /app
COPY config.yaml .
COPY custom_callbacks.py .

# Make sure your docker/entrypoint.sh is executable
RUN chmod +x ./docker/entrypoint.sh

# Expose the necessary port
EXPOSE 4000/tcp

# Override the CMD instruction with your desired command and arguments.
CMD ["--port", "4000", "--config", "config.yaml"]
