FROM php:8.2-apache

RUN docker-php-ext-install pdo pdo_mysql \
    && a2enmod headers rewrite \
    && sed -ri 's/AllowOverride None/AllowOverride All/g' /etc/apache2/apache2.conf

COPY docker/php.ini /usr/local/etc/php/conf.d/trace.ini
COPY docker/apache.conf /etc/apache2/conf-available/trace.conf
RUN a2enconf trace

COPY docker/entrypoint.sh /usr/local/bin/trace-entrypoint
RUN sed -i 's/\r$//' /usr/local/bin/trace-entrypoint && chmod +x /usr/local/bin/trace-entrypoint

WORKDIR /var/www/html
COPY . /var/www/html
RUN chown -R www-data:www-data /var/www/html

# Render (and most hosts) tell the container which port to listen on via $PORT.
EXPOSE 80
ENTRYPOINT ["trace-entrypoint"]
