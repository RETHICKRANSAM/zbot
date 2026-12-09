-- Revoke direct RPC execution of the auth trigger function from client roles.
REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;
