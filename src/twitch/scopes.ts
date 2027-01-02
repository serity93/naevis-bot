// Scopes requested for the bot account's Twitch user token.
// chat:read / chat:edit        -> read and send chat messages
// moderator:read:chatters      -> read who is connected to a channel's chat,
//                                 which is what watchtime points are counted
//                                 from. Twitch only honours it if the bot
//                                 account is a moderator in that channel.
// moderator:read:followers     -> check whether someone follows the channel,
//                                 for follower-only custom commands. Also
//                                 needs the bot to be a moderator there.
//
// Moderation scopes (timeouts, bans, message deletion) will be added here
// once that functionality is built.
export const TWITCH_SCOPES = [
  "chat:read",
  "chat:edit",
  "moderator:read:chatters",
  "moderator:read:followers",
];

// Scopes requested for the streamer's own token, saved separately with
// `npm run twitch:auth -- --broadcaster`. Only the broadcaster can grant these.
// channel:manage:redemptions -> create the bias pull reward, receive its
//                               redemptions over EventSub, and mark each one
//                               fulfilled or refund it.
export const BROADCASTER_SCOPES = ["channel:manage:redemptions"];
