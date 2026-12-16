// Cognito Pre Sign-Up trigger: accounts are confirmed right away (no email step).
// Only attached to the NEH School user pool, so it cannot confirm users of any other pool.
// autoVerifyEmail is set only when the user actually supplied an email; claiming it without
// one makes Cognito answer InvalidLambdaResponseException.
export const handler = async (event) => {
  const response = event.response || {};
  response.autoConfirmUser = true;
  const email = event.request?.userAttributes?.email;
  if (email) {
    response.autoVerifyEmail = true;
  }
  event.response = response;
  console.log(JSON.stringify({ name: 'presignup_autoconfirm', userName: event.userName, email: Boolean(email) }));
  return event;
};
