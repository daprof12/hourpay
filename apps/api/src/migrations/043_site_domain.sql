-- The platform's domain is hourpay.live: CRM email defaults that were never changed move to it.
UPDATE crm_settings SET value = 'info@hourpay.live' WHERE key = 'senderEmail' AND value = 'partners@hourpay.ng';
UPDATE crm_settings SET value = 'https://hourpay.live' WHERE key = 'website' AND value = 'https://hourpay.ng';
