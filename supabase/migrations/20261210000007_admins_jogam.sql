-- Administradores agora são pessoas reais que também jogam (têm "visão de
-- usuário" no portal). Eles passam a aparecer no ranking e podem ser elogiados.
-- Quem não deve aparecer continua sendo apenas o perfil desativado.

create or replace function public.get_ranking()
returns table (id uuid, username text, email text, dept text, diretoria text,
               points int, rank_name text)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_profile();
  return query
    select p.id, p.username, p.email::text, p.dept, p.diretoria, p.points, p.rank_name
    from public.profiles p
    where not p.disabled
    order by p.points desc, p.username;
end;
$$;

revoke all on function public.get_ranking() from public, anon;
grant execute on function public.get_ranking() to authenticated;

-- complete_mission: o colega elogiado pode ser administrador. Ajuste pontual
-- no corpo da função (o restante fica idêntico à migração 003).
do $$
declare
  v_fn  regprocedure;
  v_def text;
begin
  select p.oid::regprocedure into v_fn
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'complete_mission';
  v_def := pg_get_functiondef(v_fn);
  if position('and not disabled and not is_admin;' in v_def) = 0 then
    raise exception 'complete_mission: trecho esperado não encontrado';
  end if;
  execute replace(v_def, 'and not disabled and not is_admin;', 'and not disabled;');
end;
$$;
