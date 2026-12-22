// jira.js
// Everything Backstory needs from Jira lives in this file.
// It finds ticket IDs (like PAY-231) in text, and asks Jira what each ticket is about.

// A Jira ticket ID is: capital letters (the project key), a dash, then a number.
// For example: PAY-231 or WEB2-15.
// The last part, (?![A-Z0-9]), means "the number must not be followed by a letter or digit",
// so random codes like "credentials-36d47a32" are not mistaken for a ticket.
const TICKET_ID_PATTERN = /[A-Z][A-Z0-9]+-[0-9]+(?![A-Z0-9])/g;

// Answers we already got from Jira, saved by ticket ID, so we never ask twice.
const rememberedTickets = new Map();


// Looks through some pieces of text (commit message, PR title, branch name...)
// and gives back every ticket ID it finds, without duplicates. For example: ["PAY-231"].
function findTicketIds(texts) {
  const ticketIds = [];

  for (const text of texts) {
    // Some texts can be empty (for example, a PR with no branch name). Skip those.
    if (!text) {
      continue;
    }

    // Branch names are often lowercase ("feature/pay-231"), so search in capital letters.
    const matches = text.toUpperCase().match(TICKET_ID_PATTERN) || [];

    for (const ticketId of matches) {
      if (!ticketIds.includes(ticketId)) {
        ticketIds.push(ticketId);
      }
    }
  }

  return ticketIds;
}


// Asks Jira about one ticket.
// "connection" looks like { siteAddress: "https://mycompany.atlassian.net", email: "...", apiToken: "..." }.
// Gives back null if the ticket does not exist or Jira could not be reached.
async function findJiraTicket(connection, ticketId) {
  if (rememberedTickets.has(ticketId)) {
    return rememberedTickets.get(ticketId);
  }

  const address = `${connection.siteAddress}/rest/api/2/issue/${ticketId}?fields=summary,status,issuetype,description`;

  // Jira wants the email and token joined with ":" and turned into Base64,
  // which is the standard format for a "Basic" login header.
  const login = Buffer.from(`${connection.email}:${connection.apiToken}`).toString("base64");

  let ticketData;

  try {
    const response = await fetch(address, {
      headers: {
        "Accept": "application/json",
        "Authorization": `Basic ${login}`,
      },
    });

    // 404 means "no such ticket". This happens when text like "UTF-8" looks like a ticket ID.
    // Remember that, so we don't ask again.
    if (response.status === 404) {
      rememberedTickets.set(ticketId, null);
      return null;
    }

    if (!response.ok) {
      console.log(`Backstory: Jira answered with status ${response.status} for ${ticketId}`);
      return null;
    }

    ticketData = await response.json();
  } catch (error) {
    console.log("Backstory: could not reach Jira.", error.message);
    return null;
  }

  const ticket = {
    id: ticketId,
    title: ticketData.fields.summary,
    type: ticketData.fields.issuetype.name,
    status: ticketData.fields.status.name,
    description: shortenText(ticketData.fields.description, 300),
    link: `${connection.siteAddress}/browse/${ticketId}`,
  };

  rememberedTickets.set(ticketId, ticket);
  return ticket;
}


// Cuts long text down to a maximum length and adds "..." at the end.
function shortenText(text, maximumLength) {
  if (!text) {
    return "";
  }

  if (text.length <= maximumLength) {
    return text;
  }

  return text.substring(0, maximumLength) + "...";
}


// Share these two functions so extension.js can use them.
module.exports = { findTicketIds, findJiraTicket };
