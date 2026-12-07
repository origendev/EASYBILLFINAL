import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = (origin: string) => {
  const configured = (Deno.env.get('ALLOWED_ORIGINS') || 'http://127.0.0.1:5501,http://localhost:5500')
    .split(',').map(value => value.trim()).filter(Boolean);
  return {
    'Access-Control-Allow-Origin': configured.includes(origin) ? origin : 'null',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
    'Content-Type': 'application/json'
  };
};

Deno.serve(async (request: Request) => {
  const origin = request.headers.get('origin') || '';
  const headers = corsHeaders(origin);
  if (request.method === 'OPTIONS') return new Response('ok', { headers });
  if (request.method !== 'POST') return new Response(JSON.stringify({ error: 'Method not allowed' }), { status: 405, headers });

  try {
    const url = Deno.env.get('SUPABASE_URL');
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!url || !anonKey || !serviceRoleKey) throw new Error('Invite function environment is not configured.');
    const authorization = request.headers.get('authorization');
    if (!authorization?.startsWith('Bearer ')) return new Response(JSON.stringify({ error: 'Authentication required.' }), { status: 401, headers });

    const userClient = createClient(url, anonKey, { global: { headers: { Authorization: authorization } }, auth: { persistSession: false } });
    const { data: userResult, error: userError } = await userClient.auth.getUser();
    if (userError || !userResult.user) return new Response(JSON.stringify({ error: 'Invalid or expired session.' }), { status: 401, headers });

    const body = await request.json();
    const businessId = String(body.business_id || '');
    const name = String(body.name || '').trim();
    const email = String(body.email || '').trim().toLowerCase();
    const requestedRole = String(body.role || 'cashier').toLowerCase();
    if (!/^[0-9a-f-]{36}$/i.test(businessId)) throw new Error('A valid business ID is required.');
    if (!name || name.length > 120) throw new Error('Enter a staff name up to 120 characters.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) throw new Error('Enter a valid staff email address.');
    if (!['cashier', 'manager'].includes(requestedRole)) throw new Error('Only cashier or manager roles can be invited.');
    const password = String(body.password || '');
if (password.length < 8 || password.length > 72) throw new Error('Temporary password must be 8 to 72 characters.');

    const { data: membership, error: membershipError } = await userClient.from('business_members')
      .select('role,is_active').eq('business_id', businessId).eq('user_id', userResult.user.id).maybeSingle();
    if (membershipError) throw membershipError;
    if (!membership || membership.is_active !== true || !['owner', 'manager'].includes(membership.role)) {
      return new Response(JSON.stringify({ error: 'Owner or manager permission is required.' }), { status: 403, headers });
    }
    if (membership.role === 'manager' && requestedRole !== 'cashier') {
      return new Response(JSON.stringify({ error: 'Managers may invite cashiers only.' }), { status: 403, headers });
    }

    const admin = createClient(url, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: invitation, error: inviteError } = await admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: {name} });
    if (inviteError) throw new Error(inviteError.message);
    if (!invitation.user) throw new Error('Invitation was sent but no user record was returned; verify the invite in Supabase Auth.');

    const { error: insertError } = await admin.from('business_members').upsert({
      business_id: businessId,
      user_id: invitation.user.id,
      role: requestedRole,
      is_active: true
    }, { onConflict: 'business_id,user_id' });
    if (insertError) throw new Error(`Invitation sent, but membership could not be saved: ${insertError.message}`);

            const brevoKey = Deno.env.get('BREVO_API_KEY');
    const mailFrom = Deno.env.get('MAIL_FROM');
    if (!brevoKey || !mailFrom) throw new Error('Account created, but email is not configured (set BREVO_API_KEY and MAIL_FROM).');
    const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
    const mailResponse = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': brevoKey, 'Content-Type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        sender: { name: 'EasyBill', email: mailFrom },
        to: [{ email }],
        subject: 'Your EasyBill staff login',
        htmlContent: `<p>Hello ${esc(name)},</p><p>You have been added to EasyBill as <b>${esc(requestedRole)}</b>.</p><p><b>Email:</b> ${esc(email)}<br><b>Temporary password:</b> ${esc(password)}</p><p>Open the EasyBill app and sign in with these details.</p>`
      })
    });
    if (!mailResponse.ok) throw new Error(`Account created, but the email could not be sent: ${await mailResponse.text()}`);
        return new Response(JSON.stringify({ ok: true, email, role: requestedRole, message: 'Staff account created and login details emailed.' }), { status: 200, headers });
  } catch (error) {
    return new Response(JSON.stringify({ error: error instanceof Error ? error.message : 'Unable to invite staff.' }), { status: 400, headers });
  }
});
