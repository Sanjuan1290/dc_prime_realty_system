import { displayBusinessInstant } from '../../../utils/businessDateTime.js';

const escapeHtml = (value = '') => String(value).replace(/[&<>"']/g, character => ({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#039;',
})[character]);

export function buildBuyerFormEmail({ companyName, logoUrl, publicUrl, projectName, unitId, expiresAt }) {
  const company = escapeHtml(companyName);
  const logo = escapeHtml(logoUrl);
  const link = escapeHtml(publicUrl);
  const project = escapeHtml(projectName);
  const unit = escapeHtml(unitId);
  const deadline = displayBusinessInstant(expiresAt, { fallback: '', timeZoneLabel: true });
  const holdNotice = 'Submitting the form places the unit on a temporary hold while our team reviews your information. A separate confirmation is required to finalize the reservation.';

  return {
    subject: `Buyer Information Form — ${unitId}`,
    text: [
      companyName,
      '',
      'Buyer information form',
      'Please complete the form below so our team can review your reservation request.',
      '',
      `Project: ${projectName}`,
      `Unit: ${unitId}`,
      ...(deadline ? [`Submit by ${deadline}`] : []),
      '',
      'Open buyer form:',
      publicUrl,
      '',
      holdNotice,
    ].join('\n'),
    html: `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Buyer Information Form</title>
</head>
<body style="margin:0;padding:0;background:#f3f1ec;color:#1d2026;font-family:Arial,Helvetica,sans-serif;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">Complete the buyer form for ${unit} at ${project}.</div>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#f3f1ec" style="background-color:#f3f1ec;">
    <tr>
      <td align="center" style="padding:24px 12px;">
        <!--[if mso]><table role="presentation" width="600" cellspacing="0" cellpadding="0" border="0"><tr><td><![endif]-->
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#ffffff" style="max-width:600px;background-color:#ffffff;border:1px solid #dfdad0;border-radius:12px;border-collapse:separate;">
          <tr>
            <td bgcolor="#11141a" style="background-color:#11141a;padding:16px 24px;border-bottom:3px solid #b88c37;border-radius:11px 11px 0 0;">
              <table role="presentation" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  ${logo ? `<td valign="middle" style="padding-right:12px;"><img src="${logo}" width="46" alt="" style="display:block;width:46px;max-width:46px;height:auto;border:0;"></td>` : ''}
                  <td valign="middle" style="color:#ffffff;font-family:Georgia,'Times New Roman',serif;font-size:19px;line-height:1.2;font-weight:700;">${company}</td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:28px 24px 24px;">
              <h1 style="margin:0 0 12px;color:#14171d;font-family:Georgia,'Times New Roman',serif;font-size:30px;line-height:1.2;font-weight:700;">Buyer information form</h1>
              <p style="margin:0 0 22px;color:#42464f;font-size:16px;line-height:1.55;">Please complete the form below so our team can review your reservation request.</p>
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#faf7ef" style="background-color:#faf7ef;border:1px solid #e6dcc3;border-radius:8px;table-layout:fixed;">
                <tr>
                  <td width="62%" valign="top" style="padding:14px;border-right:1px solid #e6dcc3;overflow-wrap:anywhere;">
                    <p style="margin:0 0 5px;color:#705821;font-size:12px;line-height:1.4;font-weight:700;">Project</p>
                    <p style="margin:0;color:#1d2026;font-size:16px;line-height:1.35;font-weight:700;">${project}</p>
                  </td>
                  <td width="38%" valign="top" style="padding:14px;overflow-wrap:anywhere;">
                    <p style="margin:0 0 5px;color:#705821;font-size:12px;line-height:1.4;font-weight:700;">Unit</p>
                    <p style="margin:0;color:#1d2026;font-size:16px;line-height:1.35;font-weight:700;">${unit}</p>
                  </td>
                </tr>
              </table>
              <table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin-top:22px;">
                <tr>
                  <td align="center" bgcolor="#d2aa56" style="background-color:#d2aa56;border-radius:7px;mso-padding-alt:13px 22px;">
                    <a href="${link}" style="display:inline-block;border:1px solid #d2aa56;border-radius:7px;padding:13px 22px;color:#14171d;font-size:15px;line-height:20px;font-weight:700;text-decoration:none;mso-padding-alt:0;">Open buyer form</a>
                  </td>
                </tr>
              </table>
              ${deadline ? `<p style="margin:11px 0 0;color:#42464f;font-size:14px;line-height:1.5;"><strong style="color:#1d2026;">Submit by</strong> ${escapeHtml(deadline)}</p>` : ''}
              <p style="margin:22px 0 0;border-top:1px solid #e7e2d8;padding-top:17px;color:#42464f;font-size:14px;line-height:1.55;">${holdNotice}</p>
            </td>
          </tr>
          <tr>
            <td bgcolor="#faf9f6" style="background-color:#faf9f6;border-top:1px solid #e7e2d8;border-radius:0 0 11px 11px;padding:16px 24px;color:#4e5159;font-size:13px;line-height:1.5;">
              You can also <a href="${link}" style="color:#6c501d;font-weight:700;text-decoration:underline;">open the buyer form in your browser</a>.
            </td>
          </tr>
        </table>
        <!--[if mso]></td></tr></table><![endif]-->
      </td>
    </tr>
  </table>
</body>
</html>`,
  };
}
