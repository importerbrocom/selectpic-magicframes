<?php

return [

    /*
    |--------------------------------------------------------------------------
    | Third Party Services
    |--------------------------------------------------------------------------
    |
    | This file is for storing the credentials for third party services such
    | as Mailgun, Postmark, AWS and more. This file provides the de facto
    | location for this type of information, allowing packages to have
    | a conventional file to locate the various service credentials.
    |
    */

    'postmark' => [
        'token' => env('POSTMARK_TOKEN'),
    ],

    'ses' => [
        'key' => env('AWS_ACCESS_KEY_ID'),
        'secret' => env('AWS_SECRET_ACCESS_KEY'),
        'region' => env('AWS_DEFAULT_REGION', 'us-east-1'),
    ],

    'resend' => [
        'key' => env('RESEND_KEY'),
    ],

    'slack' => [
        'notifications' => [
            'bot_user_oauth_token' => env('SLACK_BOT_USER_OAUTH_TOKEN'),
            'channel' => env('SLACK_BOT_USER_DEFAULT_CHANNEL'),
        ],
    ],

    // Sign-in with Google for studio admins (see GoogleLoginController).
    'google_login' => [
        'client_id' => env('GOOGLE_LOGIN_CLIENT_ID'),
        'client_secret' => env('GOOGLE_LOGIN_CLIENT_SECRET'),
        // Must match the redirect URI registered in Google Cloud Console.
        'redirect_uri' => env('GOOGLE_LOGIN_REDIRECT_URI'),
        // Comma-separated list. Empty means nobody can sign in with Google.
        'allowed_emails' => array_values(array_filter(array_map(
            fn ($e) => strtolower(trim($e)),
            explode(',', (string) env('GOOGLE_LOGIN_ALLOWED_EMAILS', ''))
        ))),
        'frontend_url' => env('FRONTEND_URL'),
    ],

    'google' => [
        // Absolute path to a service account JSON key file (preferred for
        // private folders shared with the service account).
        'service_account' => env('GOOGLE_SERVICE_ACCOUNT_JSON'),
        // API key, used as a fallback for publicly shared folders.
        'api_key' => env('GOOGLE_DRIVE_API_KEY'),
    ],

];
