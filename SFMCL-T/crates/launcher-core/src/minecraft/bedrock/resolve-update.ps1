$endpoint = 'https://fe3.delivery.mp.microsoft.com/ClientWebService/client.asmx'
$service = 'http://www.microsoft.com/SoftwareDistribution/Server/ClientWebService'
$stamp = [DateTime]::UtcNow
$update = [Guid]::Parse($env:SFMCL_BEDROCK_INPUT)
$request = @"
<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope" xmlns:a="http://www.w3.org/2005/08/addressing" xmlns:u="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd">
  <s:Header>
    <a:Action s:mustUnderstand="1">$service/GetExtendedUpdateInfo2</a:Action>
    <a:MessageID>urn:uuid:$([Guid]::NewGuid())</a:MessageID>
    <a:To>$endpoint</a:To>
    <o:Security s:mustUnderstand="1" xmlns:o="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd">
      <u:Timestamp><u:Created>$($stamp.ToString('o'))</u:Created><u:Expires>$($stamp.AddMinutes(5).ToString('o'))</u:Expires></u:Timestamp>
      <t:WindowsUpdateTicketsToken xmlns:t="http://schemas.microsoft.com/msus/2014/10/WindowsUpdateAuthorization" u:id="ClientMSA">
        <t:TicketType Name="AAD" Version="1.0" Policy="MBI_SSL"/>
      </t:WindowsUpdateTicketsToken>
    </o:Security>
  </s:Header>
  <s:Body>
    <GetExtendedUpdateInfo2 xmlns="$service">
      <protocolVersion>1.81</protocolVersion>
      <updateIDs><UpdateIdentity><UpdateID>$update</UpdateID><RevisionNumber>1</RevisionNumber></UpdateIdentity></updateIDs>
      <infoTypes><XmlUpdateFragmentType>FileUrl</XmlUpdateFragmentType></infoTypes>
    </GetExtendedUpdateInfo2>
  </s:Body>
</s:Envelope>
"@
$reply = Invoke-RestMethod -Method Post -Uri $endpoint -ContentType 'application/soap+xml; charset=utf-8' -Body $request -TimeoutSec 30 -UserAgent 'Windows-Update-Agent/10.0.19041.2546 Client-Protocol/1.81'
$locations = $reply.Envelope.Body.GetExtendedUpdateInfo2Response.GetExtendedUpdateInfo2Result.FileLocations.FileLocation
foreach ($location in $locations) {
    if (([uri]$location.Url).Host -eq 'tlu.dl.delivery.mp.microsoft.com' -and $location.FileDigest) {
        $location.Url
        $location.FileDigest
        return
    }
}
throw 'Windows Update did not return a package URL.'
