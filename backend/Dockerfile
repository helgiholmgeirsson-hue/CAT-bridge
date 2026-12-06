FROM python:3.12-slim
WORKDIR /app
COPY backend/requirements-hosted.txt ./requirements.txt
RUN python -m pip install --no-cache-dir -r requirements.txt && useradd --system --no-create-home bridge
COPY backend/*.py ./
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
USER bridge
EXPOSE 8080
CMD ["sh", "-c", "exec gunicorn --workers 1 --threads 8 --timeout 120 --bind \"0.0.0.0:${PORT:-8080}\" 'hosted:create_app()'"]
