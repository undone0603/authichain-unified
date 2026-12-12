FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_DISABLE_PIP_VERSION_CHECK=1
WORKDIR /srv
COPY services/agentz-replay-broker/requirements.txt /srv/requirements.txt
RUN pip install --no-cache-dir -r /srv/requirements.txt
COPY agentz/replay_broker /srv/agentz/replay_broker
COPY agentz/__init__.py /srv/agentz/__init__.py
ENV PYTHONPATH=/srv
USER 10001:10001
EXPOSE 8080
CMD ["uvicorn", "agentz.replay_broker.app:app", "--host", "0.0.0.0", "--port", "8080"]
