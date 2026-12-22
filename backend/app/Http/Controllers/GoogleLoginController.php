<?php

namespace App\Http\Controllers;

use App\Models\User;
use Illuminate\Http\RedirectResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Str;

/**
 * Sign-in with Google for studio admins (OAuth 2.0, authorization code flow).
 *
 * Only emails listed in GOOGLE_LOGIN_ALLOWED_EMAILS can sign in, and each
 * must already have a user account. The result is handed back to the
 * frontend in the URL fragment, which the browser never sends to a server.
 */
class GoogleLoginController extends Controller
{
    private const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
    private const TOKEN_URL = 'https://oauth2.googleapis.com/token';
    private const USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';

    public function redirect(): RedirectResponse
    {
        if (! $this->configured()) {
            return $this->fail('not_configured');
        }

        $state = Str::random(40);
        Cache::put($this->stateKey($state), true, now()->addMinutes(10));

        return redirect(self::AUTH_URL.'?'.http_build_query([
            'client_id' => config('services.google_login.client_id'),
            'redirect_uri' => config('services.google_login.redirect_uri'),
            'response_type' => 'code',
            'scope' => 'openid email profile',
            'state' => $state,
            'prompt' => 'select_account',
        ]));
    }

    public function callback(Request $request): RedirectResponse
    {
        if ($request->query('error') !== null) {
            return $this->fail('cancelled');
        }

        // The state value must match one we issued, and can be used only once.
        $state = (string) $request->query('state', '');
        if ($state === '' || ! Cache::pull($this->stateKey($state))) {
            return $this->fail('state');
        }

        $code = (string) $request->query('code', '');
        if ($code === '' || ! $this->configured()) {
            return $this->fail('exchange');
        }

        $tokenResponse = Http::asForm()->timeout(15)->post(self::TOKEN_URL, [
            'code' => $code,
            'client_id' => config('services.google_login.client_id'),
            'client_secret' => config('services.google_login.client_secret'),
            'redirect_uri' => config('services.google_login.redirect_uri'),
            'grant_type' => 'authorization_code',
        ]);
        $accessToken = $tokenResponse->successful() ? $tokenResponse->json('access_token') : null;
        if (! is_string($accessToken) || $accessToken === '') {
            return $this->fail('exchange');
        }

        $info = Http::withToken($accessToken)->timeout(15)->get(self::USERINFO_URL);
        if (! $info->successful()) {
            return $this->fail('userinfo');
        }

        $email = strtolower(trim((string) $info->json('email', '')));
        $verified = filter_var($info->json('email_verified'), FILTER_VALIDATE_BOOLEAN);
        if ($email === '' || ! $verified) {
            return $this->fail('unverified');
        }

        if (! in_array($email, config('services.google_login.allowed_emails', []), true)) {
            return $this->fail('not_allowed');
        }

        $user = User::whereRaw('LOWER(email) = ?', [$email])->first();
        if (! $user) {
            return $this->fail('no_account');
        }

        $token = $user->createToken('admin', ['admin'], now()->addDays(14));

        return redirect($this->frontendUrl().'/#google_token='.$token->plainTextToken);
    }

    private function configured(): bool
    {
        return (bool) config('services.google_login.client_id')
            && (bool) config('services.google_login.client_secret')
            && (bool) config('services.google_login.redirect_uri');
    }

    private function fail(string $code): RedirectResponse
    {
        return redirect($this->frontendUrl().'/#google_error='.$code);
    }

    private function frontendUrl(): string
    {
        return rtrim((string) config('services.google_login.frontend_url'), '/');
    }

    private function stateKey(string $state): string
    {
        return 'google_login_state:'.$state;
    }
}
