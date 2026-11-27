-- Тестовые пользователи. owner — единственный, чей email разрешён; stranger — посторонний.
insert into auth.users (id, email) values
  ('11111111-0000-0000-0000-0000000000a1', 'owner@example.test'),
  ('11111111-0000-0000-0000-0000000000ff', 'stranger@example.test');
insert into private.allowed_emails (email) values ('owner@example.test');
