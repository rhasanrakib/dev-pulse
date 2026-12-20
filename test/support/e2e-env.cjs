// Runs before every e2e file, ahead of its `dotenv/config`, which never
// overrides a variable that is already set. Settings a developer may switch
// in their own .env are pinned here, so the suite tests the same app for
// everyone (tests of the other setting override it themselves).
process.env.TWO_FACTOR_ENABLED = 'true';
