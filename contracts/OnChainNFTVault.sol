// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

interface IERC165 {
    function supportsInterface(bytes4 interfaceId) external view returns (bool);
}

interface IERC721Receiver {
    function onERC721Received(
        address operator,
        address from,
        uint256 tokenId,
        bytes calldata data
    ) external returns (bytes4);
}

/// @title OnChainNFTVault - 100% On-Chain Chunked SSTORE2 Image & NFT Storage
/// @notice Compatible with CointMU Private Blockchain (Geth 1.10.26, Chain ID 1912, evmVersion: paris).
contract OnChainNFTVault is IERC165 {
    uint256 public constant MAX_CHUNK_BYTES = 16384;
    uint256 public constant MAX_CHUNKS_PER_TOKEN = 512;
    uint256 public constant MAX_TOKENURI_INLINE_BYTES = 204800;
    uint256 public constant MAX_SHORT_TEXT = 160;
    uint256 public constant MAX_DESC_TEXT = 1000;

    string private constant _BASE64_TABLE =
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    bytes16 private constant _HEX_SYMBOLS = "0123456789abcdef";

    struct MintInput {
        string name;
        string description;
        string collection;
        string mimeType;
        uint32 width;
        uint32 height;
        uint32 totalBytes;
        uint16 expectedChunks;
        bytes32 contentHash;
    }

    struct TokenMeta {
        uint256 tokenId;
        address creator;
        address currentOwner;
        uint32 width;
        uint32 height;
        uint32 totalBytes;
        uint16 expectedChunks;
        uint16 uploadedChunks;
        bool finalized;
        bool burned;
        uint256 createdAt;
        bytes32 contentHash;
        string name;
        string description;
        string collection;
        string mimeType;
    }

    uint256 private nextTokenId;
    uint256 public activeTokenCount;

    mapping(uint256 => address) private owners;
    mapping(address => uint256) private balances;
    mapping(uint256 => address) private tokenApprovals;
    mapping(address => mapping(address => bool)) private operatorApprovals;

    mapping(uint256 => TokenMeta) private tokenMeta;
    mapping(uint256 => address[]) private tokenChunks;

    event Transfer(address indexed from, address indexed to, uint256 indexed tokenId);
    event Approval(address indexed owner, address indexed approved, uint256 indexed tokenId);
    event ApprovalForAll(address indexed owner, address indexed operator, bool approved);

    event TokenMinted(
        uint256 indexed tokenId,
        address indexed creator,
        string name,
        string collection,
        string mimeType,
        uint32 totalBytes,
        uint16 expectedChunks,
        bytes32 contentHash
    );
    event ChunkStored(
        uint256 indexed tokenId,
        uint16 indexed chunkIndex,
        address pointer,
        uint256 byteLength
    );
    event TokenFinalized(
        uint256 indexed tokenId,
        bytes32 contentHash,
        uint32 totalBytes
    );
    event TokenBurned(uint256 indexed tokenId, address indexed burner);

    // =========================================================================
    // ERC-165 & ERC-721 Metadata
    // =========================================================================

    function name() external pure returns (string memory) {
        return "CointMU On-Chain Vault";
    }

    function symbol() external pure returns (string memory) {
        return "CMUV";
    }

    function supportsInterface(bytes4 interfaceId) external pure override returns (bool) {
        return
            interfaceId == 0x01ffc9a7 || // ERC-165
            interfaceId == 0x80ac58cd || // ERC-721
            interfaceId == 0x5b5e139f;   // ERC-721Metadata
    }

    function totalMinted() external view returns (uint256) {
        return nextTokenId;
    }

    // =========================================================================
    // ERC-721 Core
    // =========================================================================

    function balanceOf(address owner) external view returns (uint256) {
        require(owner != address(0), "Balance query for zero address");
        return balances[owner];
    }

    function ownerOf(uint256 tokenId) public view returns (address) {
        address tokenOwner = owners[tokenId];
        require(tokenOwner != address(0), "Token does not exist");
        return tokenOwner;
    }

    function getApproved(uint256 tokenId) external view returns (address) {
        require(owners[tokenId] != address(0), "Token does not exist");
        return tokenApprovals[tokenId];
    }

    function isApprovedForAll(address owner, address operator) external view returns (bool) {
        return operatorApprovals[owner][operator];
    }

    function approve(address to, uint256 tokenId) external {
        address tokenOwner = ownerOf(tokenId);
        require(to != tokenOwner, "Approval to current owner");
        require(
            msg.sender == tokenOwner || operatorApprovals[tokenOwner][msg.sender],
            "Not owner nor approved for all"
        );
        tokenApprovals[tokenId] = to;
        emit Approval(tokenOwner, to, tokenId);
    }

    function setApprovalForAll(address operator, bool approved) external {
        require(operator != msg.sender, "Approve to caller");
        operatorApprovals[msg.sender][operator] = approved;
        emit ApprovalForAll(msg.sender, operator, approved);
    }

    function transferFrom(address from, address to, uint256 tokenId) public {
        require(_isApprovedOrOwner(msg.sender, tokenId), "Not owner nor approved");
        _transfer(from, to, tokenId);
    }

    function safeTransferFrom(address from, address to, uint256 tokenId) external {
        safeTransferFrom(from, to, tokenId, "");
    }

    function safeTransferFrom(
        address from,
        address to,
        uint256 tokenId,
        bytes memory data
    ) public {
        require(_isApprovedOrOwner(msg.sender, tokenId), "Not owner nor approved");
        _transfer(from, to, tokenId);
        require(_checkOnERC721Received(from, to, tokenId, data), "Receiver rejected ERC721");
    }

    // =========================================================================
    // SSTORE2 Chunked Mint, Append & Burn
    // =========================================================================

    function mintWithFirstChunk(
        MintInput calldata _input,
        bytes calldata _firstChunk
    ) external returns (uint256 tokenId) {
        _validateMintInput(_input, _firstChunk.length);

        nextTokenId += 1;
        tokenId = nextTokenId;

        owners[tokenId] = msg.sender;
        balances[msg.sender] += 1;
        activeTokenCount += 1;

        address pointer = _writeChunk(_firstChunk);
        tokenChunks[tokenId].push(pointer);

        bool isFinal = (_input.expectedChunks == 1);

        TokenMeta storage m = tokenMeta[tokenId];
        m.tokenId = tokenId;
        m.creator = msg.sender;
        m.currentOwner = msg.sender;
        m.width = _input.width;
        m.height = _input.height;
        m.totalBytes = _input.totalBytes;
        m.expectedChunks = _input.expectedChunks;
        m.uploadedChunks = 1;
        m.finalized = isFinal;
        m.burned = false;
        m.createdAt = block.timestamp;
        m.contentHash = _input.contentHash;
        m.name = _input.name;
        m.description = _input.description;
        m.collection = _input.collection;
        m.mimeType = _input.mimeType;

        emit Transfer(address(0), msg.sender, tokenId);
        _emitMintEvents(tokenId, pointer, _firstChunk.length);
    }

    function _emitMintEvents(
        uint256 _tokenId,
        address _pointer,
        uint256 _firstLen
    ) internal {
        TokenMeta storage m = tokenMeta[_tokenId];
        emit TokenMinted(
            _tokenId,
            m.creator,
            m.name,
            m.collection,
            m.mimeType,
            m.totalBytes,
            m.expectedChunks,
            m.contentHash
        );
        emit ChunkStored(_tokenId, 0, _pointer, _firstLen);
        if (m.finalized) {
            emit TokenFinalized(_tokenId, m.contentHash, m.totalBytes);
        }
    }

    function appendChunk(
        uint256 _tokenId,
        uint16 _chunkIndex,
        bytes calldata _chunkData
    ) external {
        require(ownerOf(_tokenId) == msg.sender, "Only token owner can append");
        TokenMeta storage m = tokenMeta[_tokenId];
        require(!m.finalized, "Token already finalized");
        require(_chunkIndex == tokenChunks[_tokenId].length, "Out of order chunk index");
        require(_chunkIndex < m.expectedChunks, "Exceeds expected chunks");
        require(
            _chunkData.length > 0 && _chunkData.length <= MAX_CHUNK_BYTES,
            "Invalid chunk size"
        );

        address pointer = _writeChunk(_chunkData);
        tokenChunks[_tokenId].push(pointer);
        m.uploadedChunks = _chunkIndex + 1;

        emit ChunkStored(_tokenId, _chunkIndex, pointer, _chunkData.length);

        if (m.uploadedChunks == m.expectedChunks) {
            m.finalized = true;
            emit TokenFinalized(_tokenId, m.contentHash, m.totalBytes);
        }
    }

    function burn(uint256 _tokenId) external {
        require(_isApprovedOrOwner(msg.sender, _tokenId), "Not owner nor approved");
        address tokenOwner = owners[_tokenId];

        delete tokenApprovals[_tokenId];
        balances[tokenOwner] -= 1;
        owners[_tokenId] = address(0);
        activeTokenCount -= 1;

        TokenMeta storage m = tokenMeta[_tokenId];
        m.burned = true;
        m.currentOwner = address(0);

        emit Transfer(tokenOwner, address(0), _tokenId);
        emit TokenBurned(_tokenId, msg.sender);
    }

    // =========================================================================
    // Read Helpers & On-Chain ERC-721 tokenURI
    // =========================================================================

    function getTokenMeta(uint256 _tokenId) external view returns (TokenMeta memory) {
        require(_tokenId > 0 && _tokenId <= nextTokenId, "Token does not exist");
        TokenMeta memory m = tokenMeta[_tokenId];
        m.currentOwner = owners[_tokenId];
        return m;
    }

    function getAllActiveTokens() external view returns (TokenMeta[] memory) {
        TokenMeta[] memory list = new TokenMeta[](activeTokenCount);
        uint256 cursor = 0;
        for (uint256 i = 1; i <= nextTokenId; i++) {
            TokenMeta storage m = tokenMeta[i];
            if (!m.burned) {
                TokenMeta memory copy = m;
                copy.currentOwner = owners[i];
                list[cursor] = copy;
                cursor += 1;
            }
        }
        return list;
    }

    function getChunkPointers(uint256 _tokenId) external view returns (address[] memory) {
        require(_tokenId > 0 && _tokenId <= nextTokenId, "Token does not exist");
        return tokenChunks[_tokenId];
    }

    function getChunkData(
        uint256 _tokenId,
        uint16 _chunkIndex
    ) external view returns (bytes memory) {
        require(_tokenId > 0 && _tokenId <= nextTokenId, "Token does not exist");
        address[] storage ptrs = tokenChunks[_tokenId];
        require(_chunkIndex < ptrs.length, "Chunk index out of bounds");
        return _readChunk(ptrs[_chunkIndex]);
    }

    function getImageBytes(uint256 _tokenId) public view returns (bytes memory) {
        require(_tokenId > 0 && _tokenId <= nextTokenId, "Token does not exist");
        address[] storage ptrs = tokenChunks[_tokenId];
        uint256 count = ptrs.length;
        uint256 totalSize = 0;

        for (uint256 i = 0; i < count; i++) {
            address ptr = ptrs[i];
            uint256 csize;
            assembly {
                csize := extcodesize(ptr)
            }
            if (csize > 1) {
                totalSize += (csize - 1);
            }
        }

        bytes memory out = new bytes(totalSize);
        uint256 writePos = 0;
        for (uint256 i = 0; i < count; i++) {
            address ptr = ptrs[i];
            uint256 csize;
            assembly {
                csize := extcodesize(ptr)
            }
            if (csize > 1) {
                uint256 dataLen = csize - 1;
                assembly {
                    extcodecopy(ptr, add(add(out, 0x20), writePos), 1, dataLen)
                }
                writePos += dataLen;
            }
        }
        return out;
    }

    function tokenURI(uint256 _tokenId) external view returns (string memory) {
        require(owners[_tokenId] != address(0), "Token does not exist");
        TokenMeta storage m = tokenMeta[_tokenId];

        bool inlineImage = m.finalized && m.totalBytes <= MAX_TOKENURI_INLINE_BYTES;
        string memory json = _buildMetadataJson(m, inlineImage, _tokenId);

        return string(abi.encodePacked("data:application/json;base64,", _base64Encode(bytes(json))));
    }

    // =========================================================================
    // Internal ERC-721 & SSTORE2 Helpers
    // =========================================================================

    function _validateMintInput(MintInput calldata _input, uint256 _firstLen) internal pure {
        uint256 nameLen = bytes(_input.name).length;
        require(nameLen > 0 && nameLen <= MAX_SHORT_TEXT, "Invalid token name");
        require(bytes(_input.description).length <= MAX_DESC_TEXT, "Description too long");
        require(bytes(_input.collection).length <= MAX_SHORT_TEXT, "Collection too long");

        uint256 mimeLen = bytes(_input.mimeType).length;
        require(mimeLen > 0 && mimeLen <= 64, "Invalid mime type");

        require(
            _input.expectedChunks >= 1 && _input.expectedChunks <= MAX_CHUNKS_PER_TOKEN,
            "Invalid chunk count"
        );
        require(_firstLen > 0 && _firstLen <= MAX_CHUNK_BYTES, "Invalid first chunk size");

        if (_input.expectedChunks == 1 && _input.totalBytes > 0) {
            require(_firstLen == _input.totalBytes, "Single chunk size mismatch");
        }
    }

    function _isApprovedOrOwner(address spender, uint256 tokenId) internal view returns (bool) {
        address tokenOwner = ownerOf(tokenId);
        return
            spender == tokenOwner ||
            tokenApprovals[tokenId] == spender ||
            operatorApprovals[tokenOwner][spender];
    }

    function _transfer(address from, address to, uint256 tokenId) internal {
        require(ownerOf(tokenId) == from, "Transfer from incorrect owner");
        require(to != address(0), "Transfer to zero address");

        delete tokenApprovals[tokenId];
        balances[from] -= 1;
        balances[to] += 1;
        owners[tokenId] = to;
        tokenMeta[tokenId].currentOwner = to;

        emit Transfer(from, to, tokenId);
    }

    function _checkOnERC721Received(
        address from,
        address to,
        uint256 tokenId,
        bytes memory data
    ) internal returns (bool) {
        uint256 codeLen;
        assembly {
            codeLen := extcodesize(to)
        }
        if (codeLen == 0) {
            return true;
        }
        try IERC721Receiver(to).onERC721Received(msg.sender, from, tokenId, data) returns (
            bytes4 retval
        ) {
            return retval == IERC721Receiver.onERC721Received.selector;
        } catch {
            return false;
        }
    }

    /// @dev Writes raw binary chunk to an immutable SSTORE2 data contract with 0x00 STOP prefix.
    ///      Header (15 bytes): PUSH4 <dataLen+1> DUP1 PUSH1 0x0e PUSH1 0x00 CODECOPY PUSH1 0x00 RETURN STOP
    function _writeChunk(bytes calldata _data) internal returns (address pointer) {
        uint256 dataLen = _data.length;
        require(dataLen > 0 && dataLen <= MAX_CHUNK_BYTES, "Invalid chunk length");

        assembly {
            let ptr := mload(0x40)
            let runtimeSize := add(dataLen, 1)
            let header := or(
                shl(248, 0x63),
                or(shl(216, runtimeSize), shl(136, 0x80600e6000396000f300))
            )
            mstore(ptr, header)
            calldatacopy(add(ptr, 15), _data.offset, dataLen)
            pointer := create(0, ptr, add(15, dataLen))
        }
        require(pointer != address(0), "SSTORE2 deployment failed");
    }

    function _readChunk(address pointer) internal view returns (bytes memory data) {
        uint256 size;
        assembly {
            size := extcodesize(pointer)
        }
        if (size <= 1) {
            return new bytes(0);
        }
        uint256 dataLen = size - 1;
        assembly {
            data := mload(0x40)
            mstore(0x40, add(data, and(add(add(dataLen, 0x20), 0x1f), not(0x1f))))
            mstore(data, dataLen)
            extcodecopy(pointer, add(data, 0x20), 1, dataLen)
        }
    }

    // =========================================================================
    // Metadata JSON, Escaping & Base64 Helpers
    // =========================================================================

    function _buildMetadataJson(
        TokenMeta storage m,
        bool inlineImage,
        uint256 tokenId
    ) internal view returns (string memory) {
        string memory attrs = string(
            abi.encodePacked(
                '[{"trait_type":"Collection","value":"', _escapeJson(m.collection),
                '"},{"trait_type":"MIME","value":"', _escapeJson(m.mimeType),
                '"},{"trait_type":"Bytes","value":', _uintToString(m.totalBytes),
                '},{"trait_type":"Chunks","value":', _uintToString(m.uploadedChunks),
                '},{"trait_type":"Finalized","value":"', m.finalized ? "true" : "false",
                '"},{"trait_type":"Storage","value":"SSTORE2-chunked-on-chain"',
                '},{"trait_type":"ContentHash","value":"', _bytes32ToHex(m.contentHash), '"}]'
            )
        );

        string memory header = string(
            abi.encodePacked(
                '{"name":"', _escapeJson(m.name),
                '","description":"', _escapeJson(m.description),
                '","attributes":', attrs
            )
        );

        if (inlineImage) {
            string memory b64Img = _base64Encode(getImageBytes(tokenId));
            return string(
                abi.encodePacked(
                    header,
                    ',"image":"data:', _escapeJson(m.mimeType), ';base64,', b64Img, '"}'
                )
            );
        }

        return string(
            abi.encodePacked(
                header,
                ',"storage":"SSTORE2-chunked-on-chain","chunkCount":',
                _uintToString(m.uploadedChunks),
                ',"totalBytes":',
                _uintToString(m.totalBytes),
                ',"contentHash":"',
                _bytes32ToHex(m.contentHash),
                '"}'
            )
        );
    }

    function _escapeJson(string memory input) internal pure returns (string memory) {
        bytes memory src = bytes(input);
        uint256 extra = 0;
        for (uint256 i = 0; i < src.length; i++) {
            bytes1 c = src[i];
            if (c == 0x22 || c == 0x5c || c == 0x0a || c == 0x0d || c == 0x09) {
                extra += 1;
            } else if (uint8(c) < 0x20) {
                extra += 5;
            }
        }
        if (extra == 0) {
            return input;
        }
        bytes memory dst = new bytes(src.length + extra);
        uint256 k = 0;
        for (uint256 i = 0; i < src.length; i++) {
            bytes1 c = src[i];
            if (c == 0x22) {
                dst[k++] = "\\"; dst[k++] = '"';
            } else if (c == 0x5c) {
                dst[k++] = "\\"; dst[k++] = "\\";
            } else if (c == 0x0a) {
                dst[k++] = "\\"; dst[k++] = "n";
            } else if (c == 0x0d) {
                dst[k++] = "\\"; dst[k++] = "r";
            } else if (c == 0x09) {
                dst[k++] = "\\"; dst[k++] = "t";
            } else if (uint8(c) < 0x20) {
                uint8 v = uint8(c);
                dst[k++] = "\\";
                dst[k++] = "u";
                dst[k++] = "0";
                dst[k++] = "0";
                dst[k++] = _HEX_SYMBOLS[v >> 4];
                dst[k++] = _HEX_SYMBOLS[v & 0x0f];
            } else {
                dst[k++] = c;
            }
        }
        return string(dst);
    }

    function _uintToString(uint256 value) internal pure returns (string memory) {
        if (value == 0) return "0";
        uint256 temp = value;
        uint256 digits = 0;
        while (temp != 0) {
            digits += 1;
            temp /= 10;
        }
        bytes memory buf = new bytes(digits);
        while (value != 0) {
            digits -= 1;
            buf[digits] = bytes1(uint8(48 + uint256(value % 10)));
            value /= 10;
        }
        return string(buf);
    }

    function _bytes32ToHex(bytes32 value) internal pure returns (string memory) {
        bytes memory buf = new bytes(66);
        buf[0] = "0";
        buf[1] = "x";
        for (uint256 i = 0; i < 32; i++) {
            uint8 b = uint8(value[i]);
            buf[2 + i * 2] = _HEX_SYMBOLS[b >> 4];
            buf[3 + i * 2] = _HEX_SYMBOLS[b & 0x0f];
        }
        return string(buf);
    }

    function _base64Encode(bytes memory data) internal pure returns (string memory) {
        if (data.length == 0) return "";
        bytes memory table = bytes(_BASE64_TABLE);
        uint256 encodedLen = 4 * ((data.length + 2) / 3);
        bytes memory result = new bytes(encodedLen);

        uint256 i = 0;
        uint256 j = 0;
        while (i < data.length) {
            uint256 a = uint8(data[i]);
            uint256 b = (i + 1 < data.length) ? uint8(data[i + 1]) : 0;
            uint256 c = (i + 2 < data.length) ? uint8(data[i + 2]) : 0;

            uint256 triple = (a << 16) | (b << 8) | c;
            result[j] = table[(triple >> 18) & 0x3f];
            result[j + 1] = table[(triple >> 12) & 0x3f];
            result[j + 2] = (i + 1 < data.length) ? table[(triple >> 6) & 0x3f] : bytes1("=");
            result[j + 3] = (i + 2 < data.length) ? table[triple & 0x3f] : bytes1("=");

            i += 3;
            j += 4;
        }
        return string(result);
    }
}
