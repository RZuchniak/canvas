#[spacetimedb::table(accessor=organization_invite)]
pub struct OrganizationInvite {
    #[primary_key]
    pub id: String,
    #[unique]
    pub token_hash: String,
    pub label: String,
    pub expires_at: i64,
    pub redeemed_by: Option<Identity>,
    #[index(btree)]
    pub revoked: bool,
}

#[spacetimedb::table(accessor=organization_member)]
pub struct OrganizationMember {
    #[primary_key]
    pub identity: Identity,
    pub invitation_id: String,
}

#[derive(SpacetimeType)]
pub struct OrganizationInviteView {
    pub id: String,
    pub label: String,
    pub expires_at: i64,
    pub redeemed: bool,
}

#[spacetimedb::reducer]
pub fn create_organization_invite(
    ctx: &ReducerContext,
    id: String,
    token: String,
    label: String,
    hours: u32,
) -> Result<(), String> {
    operator_access(ctx)?;
    id_valid(&id)?;
    bounded(&label, 100)?;
    if label.trim().is_empty() || !(1..=168).contains(&hours) || !valid_organization_token(&token) {
        return Err("Invalid organization invitation".into());
    }
    let hash = token_hash(&token);
    let invites = ctx.db.organization_invite();
    if let Some(existing) = invites.id().find(&id) {
        if existing.token_hash == hash && existing.label == label && !existing.revoked {
            return Ok(());
        }
        return Err("Invitation ID already exists".into());
    }
    if invites.token_hash().find(&hash).is_some() {
        return Err("Invitation token already used".into());
    }
    invites.insert(OrganizationInvite {
        id,
        token_hash: hash,
        label,
        expires_at: now(ctx) + i64::from(hours) * 3_600_000,
        redeemed_by: None,
        revoked: false,
    });
    Ok(())
}

fn valid_organization_token(token: &str) -> bool {
    token.len() == 64
        && token
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

#[spacetimedb::reducer]
pub fn redeem_organization_invite(ctx: &ReducerContext, token: String) -> Result<(), String> {
    trusted(ctx)?;
    if is_blocked(ctx, ctx.sender()) {
        return Err("Account disabled by the operator".into());
    }
    if !valid_organization_token(&token) {
        return Err("Organization invitation unavailable".into());
    }
    let invites = ctx.db.organization_invite();
    let mut invite = invites
        .token_hash()
        .find(token_hash(&token))
        .filter(|invite| !invite.revoked)
        .ok_or("Organization invitation unavailable")?;
    let identity = ctx.sender();
    if let Some(redeemed) = invite.redeemed_by {
        return if redeemed == identity {
            Ok(())
        } else {
            Err("Organization invitation already used".into())
        };
    }
    if invite.expires_at <= now(ctx) {
        return Err("Organization invitation expired".into());
    }
    let members = ctx.db.organization_member();
    if members.identity().find(identity).is_some() {
        return Err("You already have organization access".into());
    }
    members.insert(OrganizationMember {
        identity,
        invitation_id: invite.id.clone(),
    });
    invite.redeemed_by = Some(identity);
    invites.id().update(invite);
    Ok(())
}

#[spacetimedb::reducer]
pub fn revoke_organization_invite(ctx: &ReducerContext, id: String) -> Result<(), String> {
    operator_access(ctx)?;
    let invites = ctx.db.organization_invite();
    let mut invite = invites
        .id()
        .find(id)
        .ok_or("Organization invitation unavailable")?;
    if let Some(identity) = invite.redeemed_by {
        let members = ctx.db.organization_member();
        if members
            .identity()
            .find(identity)
            .is_some_and(|m| m.invitation_id == invite.id)
        {
            members.identity().delete(identity);
        }
    }
    invite.revoked = true;
    invites.id().update(invite);
    Ok(())
}

fn view_organization_access(ctx: &ViewContext) -> bool {
    ctx.db
        .organization_member()
        .identity()
        .find(ctx.sender())
        .is_some()
        && !ctx
            .db
            .enrollment()
            .identity()
            .find(ctx.sender())
            .is_some_and(|m| m.role == "blocked")
}

#[spacetimedb::view(accessor=my_organization_membership,public)]
pub fn my_organization_membership(ctx: &ViewContext) -> Option<OrganizationMember> {
    if view_organization_access(ctx) {
        ctx.db.organization_member().identity().find(ctx.sender())
    } else {
        None
    }
}

#[spacetimedb::view(accessor=organization_invitations,public)]
pub fn organization_invitations(ctx: &ViewContext) -> Vec<OrganizationInviteView> {
    let admin = ctx
        .db
        .operator()
        .id()
        .find(0)
        .is_some_and(|op| op.identity == ctx.sender())
        || ctx
            .db
            .enrollment()
            .identity()
            .find(ctx.sender())
            .is_some_and(|m| m.role == "admin");
    if !admin {
        return Vec::new();
    }
    let clock = ctx
        .db
        .clock()
        .id()
        .find(0)
        .map_or(i64::MAX, |clock| clock.now);
    ctx.db
        .organization_invite()
        .revoked()
        .filter(false)
        .filter(|i| i.redeemed_by.is_some() || i.expires_at > clock)
        .map(|i| OrganizationInviteView {
            id: i.id,
            label: i.label,
            expires_at: i.expires_at,
            redeemed: i.redeemed_by.is_some(),
        })
        .collect()
}
