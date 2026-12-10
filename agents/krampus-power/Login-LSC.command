#!/bin/sh
exec ssh -t escapers@krampus.local sudo -u quest-agent env PYTHONPATH=/opt/krampus-power/lumisync /usr/bin/python3 /opt/krampus-power/power.py login
