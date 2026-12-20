// Runs before every e2e file, ahead of its `dotenv/config`, which never
// overrides a variable that is already set. Settings a developer may switch
// in their own .env are pinned here, so the suite tests the same app for
// everyone (tests of the other setting override it themselves).
process.env.TWO_FACTOR_ENABLED = 'true';
// Provider and webhook tests deliver to mock servers on 127.0.0.1, which only
// this setting allows (never in production; Jest runs with NODE_ENV=test).
process.env.ALLOW_CUSTOM_WEBHOOK_HOSTS = 'true';
