#!/bin/bash

# Set your GitHub repository details
UserOrOrg="MetaCubeX"  # Replace with the GitHub username or organization
Repository="mihomo" # Replace with the GitHub repository name
ApiUrl="https://api.github.com/repos/$UserOrOrg/$Repository/releases" # GitHub API URL for the releases

current_version=$(~/mihomo/mihomo -v | grep "Mihomo" | awk '{print $3}')
echo "Current version is $current_version"


# Use curl to call the GitHub API and jq to parse JSON for releases
LatestRelease=$(curl -s $ApiUrl | jq -r '[.[] | select(.prerelease == false)] | first | .tag_name')
echo "Latest release is $LatestRelease"

if [ "$current_version" == "$LatestRelease" ]; then
    echo "No new version available."
    exit
fi

# Ask user whether to continue
read -p "Do you want to download and extract this version? (y/n) " userResponse
if [ "$userResponse" != "y" ]; then
    echo "Operation cancelled by user."
    exit
fi

# Find the download URL for the specific file
FileName="mihomo-linux-amd64-${LatestRelease}.gz"
FileUrl=$(curl -s $ApiUrl | jq -r --arg FILE "$FileName" '.[] | select(.prerelease == false) | .assets[] | select(.name == $FILE) | .browser_download_url')
echo "Download URL: $FileUrl"

# Check if the file URL was found
if [ -z "$FileUrl" ]; then
    echo "File $FileName not found in the latest release."
    exit
fi

# Download the file
OutputPath="./$FileName" # Specify the path where the file will be saved
curl -L $FileUrl -o $OutputPath
echo "Downloaded $FileName to $OutputPath"

# Extract the file
DestinationFolder="${MIHOMO_DIR}" # Replace with the desired destination folder
ExtractPath="./${FileName%.gz}"
echo $ExtractPath
gunzip $OutputPath

# Custom commands to kill and run mihomo (replace with actual commands if needed)
pkill mihomo 
echo "Terminated mihomo"
sleep 1
mv $ExtractPath "$DestinationFolder/mihomo"
chmod +x "$DestinationFolder/mihomo"

nohup ~/mihomo/mihomo -d ~/mihomo > ~/mihomo/mihomo.log 2>&1 &
echo "Started mihomo"
