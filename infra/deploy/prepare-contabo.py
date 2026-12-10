#!/usr/bin/python3
"""Forced SSH command installed by the administrator on the production host."""
import base64
import fcntl
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time
import urllib.request

DIRECTORY = Path('/var/lib/docker/volumes/portainer_data/_data/migration')
COMPOSE = DIRECTORY / 'quest-production.yaml'
REPOSITORY = 'so-s1m4/QuestControl'
SERVICE_IMAGES = {
    'api': 'api', 'web': 'web', 'document-runner': 'document-runner',
    'nginx': 'gateway', 'migrate': 'postgres', 'krampus-speech': 'krampus-speech', 'krampus-writer': 'krampus-writer',
}


def image(service, sha):
    return f'ghcr.io/so-s1m4/quest-control-{SERVICE_IMAGES[service]}:{sha}'


def github(path, token):
    request = urllib.request.Request(
        f'https://api.github.com/repos/{REPOSITORY}/{path}',
        headers={'Authorization': f'Bearer {token}', 'User-Agent': 'QuestControl-deploy'},
    )
    with urllib.request.urlopen(request, timeout=20) as response:
        return json.load(response)


def prepare(sha):
    # Only the ephemeral token of the read-only deployment job crosses SSH.
    token = sys.stdin.readline(2048).strip()
    if not token or github('git/ref/heads/main', token)['object']['sha'] != sha:
        sys.exit('Only the current main commit can be deployed')
    source = github(f'contents/infra/deploy/contabo.compose.yml?ref={sha}', token)
    compose = base64.b64decode(source['content']).decode().replace('@REVISION@', sha)

    with tempfile.TemporaryDirectory() as work:
        docker = ['docker', '--config', work]
        subprocess.run(docker + ['login', 'ghcr.io', '-u', 'so-s1m4', '--password-stdin'],
                       input=token, text=True, check=True, stdout=subprocess.DEVNULL)
        for service in SERVICE_IMAGES:
            subprocess.run(docker + ['pull', '--quiet', image(service, sha)], check=True)
        # Portainer sees its volume at /data, the host CLI sees the mount source.
        local = compose.replace('/data/migration/quest-site.yaml', str(DIRECTORY / 'quest-site.yaml'))
        proc = subprocess.run(['docker', 'compose', '-p', 'quest-preview', '-f', '-', 'config',
                               '--format', 'json'], input=local, text=True, capture_output=True)
        if proc.returncode:
            sys.exit('Release compose did not validate')
        services = json.loads(proc.stdout)['services']
        if any(services[k]['image'] != image(k, sha) for k in SERVICE_IMAGES):
            sys.exit('Release compose references an unexpected application image')
    if github('git/ref/heads/main', token)['object']['sha'] != sha:
        sys.exit('Main advanced while the images were being pulled')
    with tempfile.NamedTemporaryFile(mode='w', dir=DIRECTORY, delete=False) as out:
        out.write(compose)
        out.flush()
        os.fsync(out.fileno())
    os.replace(out.name, COMPOSE)
    print(f'Ready for Portainer: {sha}')


def verify(sha):
    for attempt in range(45):
        pending = []
        for service in SERVICE_IMAGES:
            name = f'quest-preview-{service}-1'
            run = subprocess.run(['docker', 'inspect', name], capture_output=True)
            if run.returncode:
                pending.append(service)
                continue
            container = json.loads(run.stdout)[0]
            state = container['State']
            good = state['Running'] if service != 'migrate' else (
                state['Status'] == 'exited' and state['ExitCode'] == 0)
            if container['Config']['Image'] != image(service, sha) or not good:
                pending.append(service)
        if not pending:
            print(f'Portainer applied {sha}, migrations succeeded')
            return
        time.sleep(2)
    sys.exit('Release verification failed for ' + ', '.join(pending))


if __name__ == '__main__':
    os.umask(0o077)
    command = re.fullmatch(r'(prepare|verify) ([0-9a-f]{40})', os.getenv('SSH_ORIGINAL_COMMAND', ''))
    if not command:
        sys.exit('Expected a release operation and full commit SHA')
    action, revision = command.groups()
    with open('/run/lock/quest-control-release.lock', 'w') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        (prepare if action == 'prepare' else verify)(revision)
