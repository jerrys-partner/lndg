"""Test-only Django settings. No real config, no credentials, sqlite memory."""
SECRET_KEY = 'test-only-not-a-real-secret'
DEBUG = False
ALLOWED_HOSTS = ['*']
DATABASES = {'default': {'ENGINE': 'django.db.backends.sqlite3', 'NAME': ':memory:'}}
INSTALLED_APPS = [
    'django.contrib.contenttypes',
    'django.contrib.auth',
    'rest_framework',
    'gui',
]
MIDDLEWARE = []
ROOT_URLCONF = 'gui.tests.settings'
urlpatterns = []
USE_TZ = True
MIGRATION_MODULES = {'gui': None, 'auth': None, 'contenttypes': None}
# LNDg-specific settings read by gui.views at import time.
LOGIN_REQUIRED = False
LND_NETWORK = 'mainnet'
LND_RPC_SERVER = 'localhost:10009'
LND_TLS_PATH = '/nonexistent/tls.cert'
LND_MACAROON_PATH = '/nonexistent/admin.macaroon'
LND_DATABASE_PATH = '/nonexistent'
LND_MAX_MESSAGE = '50'
