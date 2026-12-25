type RoleBearingUser = { role?: unknown } | null | undefined

export function isAdminUser(user: RoleBearingUser): boolean {
  return user?.role === 'admin'
}
