#!/bin/sh
# Start-up for the TRACE container:
#   1. listen on $PORT when the host sets one (Render does),
#   2. create/update the database tables (and load demo data if TRACE_DEMO=1 and the DB is empty),
#   3. hand over to Apache.
set -e

if [ -n "$PORT" ] && [ "$PORT" != "80" ]; then
  sed -i "s/Listen 80/Listen ${PORT}/" /etc/apache2/ports.conf
  sed -i "s/<VirtualHost \*:80>/<VirtualHost *:${PORT}>/" /etc/apache2/sites-available/000-default.conf
fi

cd /var/www/html
php scripts/install.php

exec apache2-foreground
